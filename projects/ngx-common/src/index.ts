// Services
export { API_BASE_URL } from './lib/services/api-url.token';
export { UsageService, type ConversationUsage } from './lib/services/usage.service';
export {
  ConversationService,
  type Conversation,
  type ConversationRequest,
  type ConversationStrategy,
  type HistoryMode,
  type Turn,
  type TurnExport,
  type CompletionChunkResponse,
} from './lib/services/conversation.service';
export {
  AgentService,
  type Agent,
} from './lib/services/agent.service';
export { UserService, userHasRole, type CurrentUser, type Membership, type User, type UserResponse, type RoleType } from './lib/services/user.service';
export {
  AdminConfigService,
  type AgentConfig,
  type McpServerConfig,
  type ProviderConfig,
  type LlmParameters,
  type LlmPreset,
  type Schema,
  type ModelConfig,
  type ModelPrice,
  type ConfigScope,
  type LlmConfig,
  type ExecutionType,
  type ToolDefinition,
  type AgentConfigVersion,
  type AgentTestChunk,
  type AgentTestRequest,
  type AgentConfigResponse,
  type AgentStatus,
  type VersionStatus,
} from './lib/services/admin-config.service';
export {
  TurnLogsService,
  AdminLogsService,
  AnalyticsLogsService,
  UserLogsService,
  TURN_LOGS,
  type TurnLogsScope,
  type TurnLog,
  type TurnLogDetail,
  type TurnLogRequest,
} from './lib/services/turn-logs.service';
export { GroupService, type Group, type GroupWithCount, type GroupRequest } from './lib/services/group.service';
export { ThemeService, type Theme } from './lib/services/theme.service';
export { ChatTemplateService, type ChatTemplate } from './lib/services/chat-template.service';
export type { LlmProvider } from './lib/models/llm-provider';
export { type Origin, ORIGIN_LABELS, originLabel } from './lib/models/origin';
export * from './lib/models/turn-execution';

// HTTP
export { HttpLoadingService } from './lib/http/http-loading.service';
export { httpLoadingInterceptor } from './lib/http/http-loading.interceptor';
export { bsonDateInterceptor, normalizeBsonDates } from './lib/http/bson-date.interceptor';
export { postEventStream, saveAttachment, type StreamAttachment, type StreamEvent } from './lib/http/event-stream';

// Auth
export { AuthService, type AuthUser } from './lib/auth/auth.service';
export { authGuard, noAuthGuard, roleGuard, roleRedirectGuard } from './lib/auth/auth.guard';
export { APP_FEATURES, type AppFeatures, featureGuard } from './lib/config/app-features';
export { authInterceptor, SKIP_AUTH } from './lib/auth/auth.interceptor';
export { LOGIN_CONFIG, type LoginConfig } from './lib/auth/login.config';
export { landingPage, lastPageRedirect, saveLastPage } from './lib/auth/landing-page';

// UI
export { PageLayoutComponent } from './lib/ui/page-layout/page-layout.component';
export { UserMenuComponent } from './lib/ui/user-menu/user-menu.component';
export { ChatComponent } from './lib/ui/chat/chat.component';
export { ChatMessagesComponent } from './lib/ui/chat/chat-messages.component';
export { ChatPromptComponent } from './lib/ui/chat/chat-prompt.component';
export { ThreePanelLayoutComponent } from './lib/ui/three-panel-layout/three-panel-layout.component';
export { MarkdownPipe } from './lib/ui/chat/markdown.pipe';
export { InlineMarkdownPipe } from './lib/ui/chat/inline-markdown.pipe';
export type { ChatMessage } from './lib/ui/chat/chat-message';
export { MessageRendererComponent } from './lib/ui/message-renderer/message-renderer.component';
export type { StructuredResponse, Section } from './lib/ui/message-renderer/message-renderer.types';
export { CONSUMER_BUZZ_ICON_NAMES } from './lib/ui/message-renderer/sections/consumer-buzz-section.component';
export { extractCompleteSections, extractSuggestedPrompts, looksLikeSectionsJson } from './lib/ui/message-renderer/section-parsing';
export { UsageComponent } from './lib/ui/usage/usage.component';
export { ConversationFormComponent } from './lib/ui/conversation-form/conversation-form.component';
export { ConversationDetailComponent } from './lib/ui/conversation-detail/conversation-detail.component';
export { NewConversationComponent } from './lib/ui/new-conversation/new-conversation.component';
export { AgentsPageComponent } from './lib/ui/agents-page/agents-page.component';
export { ChatsPageComponent } from './lib/ui/chats-page/chats-page.component';
export { NewChatComponent } from './lib/ui/new-chat/new-chat.component';
export { TitleBarComponent } from './lib/ui/title-bar/title-bar.component';
// App shell (sidebar + title bar + page header) — used by rustic-ai-ng; separate from TitleBarComponent.
export { AppShellComponent } from './lib/ui/app-shell/app-shell.component';
export { ShellSidebarComponent } from './lib/ui/app-shell/shell-sidebar.component';
export { ShellTitleBarComponent } from './lib/ui/app-shell/shell-title-bar.component';
export { activeShellNavChild, activeShellNavItem, activeShellNavPath, type ShellNavItem, shellNavTarget } from './lib/ui/app-shell/shell-nav';
// Tenant admin (rustic-ai-ng)
export { InviteService, type CreateInviteRequest, type Invite, type InviteStatus } from './lib/services/invite.service';
export {
  ProjectService,
  type Project,
  type ProjectChunkConfig,
  type ProjectCreateRequest,
  type ProjectFile,
  type ProjectFileStatus,
  type ProjectSearchRequest,
  type ProjectSearchResult,
  type ProjectUpdateRequest,
} from './lib/services/project.service';
export { ProjectsPageComponent } from './lib/ui/projects/projects-page.component';
export { ProjectFilesPageComponent } from './lib/ui/projects/project-files-page.component';
export { ProjectSearchPageComponent } from './lib/ui/projects/project-search-page.component';
export { InvitesPageComponent } from './lib/ui/tenant-admin/invites-page.component';
export { AccessGroupsComponent } from './lib/ui/admin-access/access-groups.component';
export { AccessUsersComponent } from './lib/ui/admin-access/access-users.component';
export { ConfigProvidersComponent } from './lib/ui/admin-config/config-providers.component';
export { ConfigAgentsComponent } from './lib/ui/admin-config/config-agents.component';
export { LoginComponent } from './lib/ui/login/login.component';
export { AdminPageComponent } from './lib/ui/admin-page/admin-page.component';
export { ADMIN_ROUTES } from './lib/ui/admin-page/admin.routes';
export { AGENT_CONFIG_ROUTES } from './lib/ui/admin-config/agent-config.routes';
export { McpServersPageComponent } from './lib/ui/platform/mcp-servers-page.component';
export { ChatTemplatesPageComponent } from './lib/ui/platform/chat-templates-page.component';
export { LlmPresetsPageComponent } from './lib/ui/platform/llm-presets-page.component';
export { SchemasPageComponent } from './lib/ui/platform/schemas-page.component';
export { PageBreadcrumbs, type PageCrumb } from './lib/ui/breadcrumbs/page-breadcrumbs';
export { BreadcrumbBarComponent } from './lib/ui/breadcrumbs/breadcrumb-bar.component';
export { LOGS_ROUTES, USER_LOGS_ROUTE } from './lib/ui/logs/logs.routes';
export { AgentTestSessions, type AgentTestSession, type TestVersionChoice } from './lib/services/agent-test-sessions';
export * from './lib/services/chunk-reload';
