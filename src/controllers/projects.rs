//! Projects are opened by management and are the container into which staff and
//! clients are onboarded. Access rules enforced here:
//!   * create a project ................... management only
//!   * onboard, change or remove a member . management only
//!   * view a project ..................... management, or a user onboarded to it
//!
//! Management is not on a project: a manager's access comes from the role and
//! covers every project, so a manager is never a member and cannot be removed
//! from one. `managers` lists them next to the members, so a project shows
//! everyone who can open it.
use loco_rs::prelude::*;
use sea_orm::SqlErr;
use serde::{Deserialize, Serialize};

use super::access;
use crate::models::_entities::{project_members, projects, users};
use crate::models::project_members::{Access, MemberRole};
use crate::models::users::{UserRole, UserStatus};
use crate::security::CurrentUser;
use crate::validation::{self, MAX_DESCRIPTION, MAX_EMAIL, MAX_TITLE};
use crate::views::member::MemberResponse;
use crate::views::project::ProjectResponse;
use crate::views::user::UserSummary;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateProjectParams {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OnboardParams {
    /// Email of the existing user to add to the project.
    pub user_email: String,
    /// Capacity to onboard them in.
    pub role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MemberRoleParams {
    /// Capacity the member holds from now on.
    pub role: String,
}

/// Loads a project by id or returns 404.
async fn load_project(ctx: &AppContext, id: i64) -> Result<projects::Model> {
    projects::Entity::find_by_id(id)
        .one(&ctx.db)
        .await?
        .ok_or_else(|| Error::NotFound)
}

/// Loads a membership of `project_id` by its id or returns 404.
async fn load_member(
    ctx: &AppContext,
    project_id: i64,
    member_id: i64,
) -> Result<project_members::Model> {
    project_members::Entity::find_by_id(member_id)
        .filter(project_members::Column::ProjectId.eq(project_id))
        .one(&ctx.db)
        .await?
        .ok_or_else(|| Error::NotFound)
}

#[debug_handler]
pub async fn create(
    CurrentUser(user): CurrentUser,
    State(ctx): State<AppContext>,
    Json(params): Json<CreateProjectParams>,
) -> Result<Response> {
    if !user.is_manager() {
        return Err(crate::security::forbidden(
            "only management can create projects",
        ));
    }

    validation::required_text("name", &params.name, MAX_TITLE)?;
    if let Some(description) = &params.description {
        validation::text("description", description, MAX_DESCRIPTION)?;
    }

    let project = projects::ActiveModel {
        name: Set(params.name),
        description: Set(params.description),
        created_by: Set(user.id),
        ..Default::default()
    }
    .insert(&ctx.db)
    .await?;

    let access = Access::of(&user, None).ok_or_else(|| Error::NotFound)?;
    format::json(ProjectResponse::new(&project, access))
}

#[debug_handler]
pub async fn list(
    CurrentUser(user): CurrentUser,
    State(ctx): State<AppContext>,
) -> Result<Response> {
    // The projects that exist for this user, each with what they may do on it.
    let memberships = project_members::Entity::find()
        .filter(project_members::Column::UserId.eq(user.id))
        .all(&ctx.db)
        .await?;
    let response: Vec<ProjectResponse> = projects::Entity::find()
        .all(&ctx.db)
        .await?
        .iter()
        .filter_map(|project| {
            let membership = memberships.iter().find(|m| m.project_id == project.id);
            Access::of(&user, membership).map(|access| ProjectResponse::new(project, access))
        })
        .collect();
    format::json(response)
}

#[debug_handler]
pub async fn show(
    CurrentUser(user): CurrentUser,
    Path(project_id): Path<i64>,
    State(ctx): State<AppContext>,
) -> Result<Response> {
    let project = load_project(&ctx, project_id).await?;
    let access = access(&ctx, &user, project.id).await?;
    format::json(ProjectResponse::new(&project, access))
}

#[debug_handler]
pub async fn onboard(
    CurrentUser(user): CurrentUser,
    Path(project_id): Path<i64>,
    State(ctx): State<AppContext>,
    Json(params): Json<OnboardParams>,
) -> Result<Response> {
    if !user.is_manager() {
        return Err(crate::security::forbidden(
            "only management can onboard members",
        ));
    }
    let project = load_project(&ctx, project_id).await?;

    validation::required_text("user_email", &params.user_email, MAX_EMAIL)?;
    let role = MemberRole::parse(&params.role).map_err(Error::BadRequest)?;
    // Typed by a person: the spaces around an address are not part of it.
    let Some(email) = validation::address(params.user_email.trim()) else {
        return bad_request("user_email is not an address");
    };

    // Create an "invited" placeholder if the user has not signed in yet; it is
    // reconciled to their real identity on first SSO login (matched by email).
    let target = users::Model::find_or_invite(&ctx.db, &email).await?;
    if target.is_manager() {
        return bad_request("a manager already has access to every project");
    }

    // Whether they are on the project already is the database's to say: one
    // membership per person and project is its rule, and it holds as well for
    // two requests that come at the same moment.
    let added = project_members::ActiveModel {
        project_id: Set(project.id),
        user_id: Set(target.id),
        role: Set(role),
        ..Default::default()
    }
    .insert(&ctx.db)
    .await;
    let member = match added {
        Ok(member) => member,
        Err(refused)
            if matches!(
                refused.sql_err(),
                Some(SqlErr::UniqueConstraintViolation(_))
            ) =>
        {
            return bad_request("that user is already a member of this project");
        }
        Err(other) => return Err(other.into()),
    };

    format::json(MemberResponse::new(&member, &target))
}

#[debug_handler]
pub async fn change_member(
    CurrentUser(user): CurrentUser,
    Path((project_id, member_id)): Path<(i64, i64)>,
    State(ctx): State<AppContext>,
    Json(params): Json<MemberRoleParams>,
) -> Result<Response> {
    if !user.is_manager() {
        return Err(crate::security::forbidden(
            "only management can change a member's role",
        ));
    }
    let role = MemberRole::parse(&params.role).map_err(Error::BadRequest)?;
    let member = load_member(&ctx, project_id, member_id).await?;
    let target = users::Entity::find_by_id(member.user_id)
        .one(&ctx.db)
        .await?
        .ok_or_else(|| Error::NotFound)?;

    let mut member = member.into_active_model();
    member.role = Set(role);
    let member = member.update(&ctx.db).await?;

    format::json(MemberResponse::new(&member, &target))
}

#[debug_handler]
pub async fn remove_member(
    CurrentUser(user): CurrentUser,
    Path((project_id, member_id)): Path<(i64, i64)>,
    State(ctx): State<AppContext>,
) -> Result<Response> {
    if !user.is_manager() {
        return Err(crate::security::forbidden(
            "only management can remove members",
        ));
    }
    load_member(&ctx, project_id, member_id)
        .await?
        .delete(&ctx.db)
        .await?;
    format::empty()
}

/// Who can open this project without being on it: every manager.
#[debug_handler]
pub async fn managers(
    CurrentUser(user): CurrentUser,
    Path(project_id): Path<i64>,
    State(ctx): State<AppContext>,
) -> Result<Response> {
    let project = load_project(&ctx, project_id).await?;
    access(&ctx, &user, project.id).await?;

    let managers = users::Entity::find()
        .filter(users::Column::Role.eq(UserRole::Manager.as_str()))
        .filter(users::Column::Status.eq(UserStatus::Active))
        .order_by_asc(users::Column::Name)
        .all(&ctx.db)
        .await?;
    let response: Vec<UserSummary> = managers.iter().map(UserSummary::new).collect();
    format::json(response)
}

#[debug_handler]
pub async fn list_members(
    CurrentUser(user): CurrentUser,
    Path(project_id): Path<i64>,
    State(ctx): State<AppContext>,
) -> Result<Response> {
    let project = load_project(&ctx, project_id).await?;
    access(&ctx, &user, project.id).await?;

    let members = project_members::Model::list_for_project_with_users(&ctx.db, project.id).await?;
    let response: Vec<MemberResponse> = members
        .iter()
        .filter_map(|(member, user)| user.as_ref().map(|user| MemberResponse::new(member, user)))
        .collect();

    format::json(response)
}

pub fn routes() -> Routes {
    Routes::new()
        .prefix("/api/projects")
        .add("/", post(create))
        .add("/", get(list))
        .add("/{project_id}", get(show))
        .add("/{project_id}/members", post(onboard))
        .add("/{project_id}/members", get(list_members))
        .add("/{project_id}/managers", get(managers))
        .add("/{project_id}/members/{member_id}", put(change_member))
        .add("/{project_id}/members/{member_id}", delete(remove_member))
}
