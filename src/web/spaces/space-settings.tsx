// A space's settings, in pages: General (renaming it, unless it is a person's own space named for
// them, the model and reasoning effort its new threads start with, or the org's, the name its agent
// goes by, or the org's, and deleting it
// when it is not the primary space, or with its threads when it is a team member's own, and the
// agent's instructions there), Members for a shared space,
// the agent's Tools and MCPs there, with one table of MCP servers, the org's that the space may
// turn off for itself beside its own, and a page for each of its own, its Skills, and the Memory the
// agent keeps there. They are
// there only for those who manage it (its owners, and a team org's owners). A team org's owner who manages a space without being in it reads its threads once
// they give themselves a role in it.

import { AllowPublicArtifacts } from "@/web/artifacts/public-setting";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Navigate, Outlet, useNavigate } from "@tanstack/react-router";
import {
  BrainIcon,
  FileTextIcon,
  HardDriveIcon,
  Settings2Icon,
  TerminalIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect } from "react";

import { namedForPerson, type SpaceSummary } from "@/shared/spaces.ts";
import { useMissingModel } from "@/web/models/model-picker";
import { SpaceMembers } from "@/web/spaces/space-members";
import { EFFORT_LABELS, EffortField, modelName, ModelField } from "@/web/models/default-fields";
import { SpaceInstructions } from "@/web/instructions/instructions";
import { SpaceSkills } from "@/web/skills/pages";
import { SpaceMemory } from "@/web/memory/space-memory";
import { HostsPage } from "@/web/environments/hosts-page";
import { WorkspacesPage } from "@/web/environments/workspaces-page";
import { SettingsCard, SettingsTitle } from "@/web/shell/settings-page";
import { PressLink } from "@/web/components/press-link";
import { SettingsShell, settingsNavLink } from "@/web/shell/settings-shell";
import { McpServerPage } from "@/web/mcp/servers/page";
import { McpServersCard } from "@/web/mcp/servers/card";
import { SpaceToolsList } from "@/web/agent/tools-list";
import { FieldError, FieldGroup } from "@/web/components/ui/field";
import { rememberSpace } from "@/web/spaces/last-space";
import { defaultEffortQuery, defaultModelQuery, modelsQuery } from "@/web/models/queries";
import { spacesQuery } from "@/web/spaces/queries";
import { agentNameQuery } from "@/web/orgs/queries";
import { spaceThreadsQuery } from "@/web/threads/queries";
import { NotFound } from "@/web/shell/not-found";
import { NameSettingField } from "@/web/shell/name-setting-field";
import { DeleteCard } from "@/web/shell/delete-card";
import { meQuery } from "@/web/auth/queries";
import { useSpaceDeletion } from "@/web/spaces/delete-space";
import { useRenameSpace, useSpaceDefaults } from "@/web/spaces/mutations";

const spaceSettingsRoute = getRouteApi("/_app/s/$spaceId/settings");

function SpaceName({ space }: { space: SpaceSummary }) {
  const rename = useRenameSpace(space.id);
  return (
    <SettingsCard title="Name">
      <NameSettingField
        label="Space name"
        saved={space.name}
        onSave={rename.mutate}
        pending={rename.isPending}
        error={rename.error?.message}
        maxLength={80}
      />
    </SettingsCard>
  );
}

// The model and effort the space's new threads start with, or the org's.
function SpaceModel({ space }: { space: SpaceSummary }) {
  const models = useQuery(modelsQuery);
  const orgModel = useQuery(defaultModelQuery);
  const orgEffort = useQuery(defaultEffortQuery);
  const defaults = useSpaceDefaults(space.id);
  const list = models.data?.models ?? [];

  const orgModelName = modelName(list, orgModel.data?.ref ?? null) ?? "none picked";
  // While the space's model is turned off or gone, its threads take the org's model and effort.
  const fallingBack = !!useMissingModel(list, space.defaultModel, models.isPending);
  const orgEffortName = orgEffort.data?.effort ? EFFORT_LABELS[orgEffort.data.effort] : "Medium";
  return (
    <SettingsCard
      title="Models"
      description="New threads in this space start with this model and effort. Threads already started keep theirs."
      state={{
        isPending: models.isPending || orgModel.isPending || orgEffort.isPending,
        error: models.error ?? orgModel.error ?? orgEffort.error,
      }}
    >
      <FieldGroup>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <ModelField
            label="Default model"
            models={list}
            value={space.defaultModel}
            onChange={(model) => defaults.mutate({ model })}
            inherit={{ label: `Default · ${orgModelName}`, ref: orgModel.data?.ref ?? null }}
            fallback={orgModelName}
          />
          <EffortField
            value={fallingBack ? null : space.defaultEffort}
            onChange={(effort) => defaults.mutate({ effort })}
            defaultLabel={`Default · ${orgEffortName}`}
          />
        </div>
        <FieldError>{defaults.error?.message}</FieldError>
      </FieldGroup>
    </SettingsCard>
  );
}

// The name the agent goes by in the space's threads; left empty, the org's.
function SpaceAgentName({ space }: { space: SpaceSummary }) {
  const orgName = useQuery(agentNameQuery);
  const defaults = useSpaceDefaults(space.id);
  return (
    <SettingsCard title="Agent" description="Shown in threads. Empty uses the organization's.">
      <NameSettingField
        label="Agent name"
        saved={space.agentName ?? ""}
        onSave={(agentName) => defaults.mutate({ agentName: agentName || null })}
        pending={defaults.isPending}
        error={defaults.error?.message}
        maxLength={40}
        placeholder={orgName.data?.name}
        optional
      />
    </SettingsCard>
  );
}

// A team org member's own space goes to trash with its threads; any other is deleted once it has
// none.
function DeleteSpace({ space, own }: { space: SpaceSummary; own: boolean }) {
  const navigate = useNavigate();
  const threads = useQuery({ ...spaceThreadsQuery(space.id), enabled: space.role !== null });
  const count = threads.data?.total ?? 0;
  const deletion = useSpaceDeletion({
    space,
    own,
    threads: count,
    leave: () => navigate({ to: "/" }),
  });

  return (
    <DeleteCard
      title="Delete space"
      description={
        own
          ? "It goes to trash with its threads."
          : count > 0
            ? `It has ${count} ${count === 1 ? "thread" : "threads"}; only a space without threads can be deleted.`
            : "Only a space without threads can be deleted."
      }
      blocked={!own && count > 0}
      {...deletion}
    />
  );
}

// The space whose settings are open, once the spaces are read.
function useSettingsSpace() {
  const { spaceId } = spaceSettingsRoute.useParams();
  const spaces = useQuery(spacesQuery);
  return { spaceId, spaces, space: spaces.data?.find((s) => s.id === spaceId) };
}

// The space's settings pages, with the list of them beside the one open. Only those who manage
// the space have them; for anyone else they are not there.
export function SpaceSettingsShell() {
  const { spaceId, spaces, space } = useSettingsSpace();

  useEffect(() => rememberSpace(spaceId), [spaceId]);

  if (spaces.isSuccess && !space) return <NotFound what="space" id={spaceId} />;
  if (space && !space.manage) return <NotFound what="space" />;

  const params = { spaceId };
  return (
    <SettingsShell
      crumbs={[
        { label: space?.name ?? "", link: { to: "/s/$spaceId", params } },
        { label: "Settings" },
      ]}
      label="Space settings"
      links={
        <>
          <li className="shrink-0">
            <PressLink
              to="/s/$spaceId/settings"
              params={params}
              activeOptions={{ exact: true }}
              className={settingsNavLink}
            >
              <Settings2Icon className="size-4" />
              General
            </PressLink>
          </li>
          {space?.kind === "shared" && (
            <li className="shrink-0">
              <PressLink
                to="/s/$spaceId/settings/members"
                params={params}
                className={settingsNavLink}
              >
                <UsersIcon className="size-4" />
                Members
              </PressLink>
            </li>
          )}
          <li className="shrink-0">
            <PressLink to="/s/$spaceId/settings/tools" params={params} className={settingsNavLink}>
              <WrenchIcon className="size-4" />
              Tools and MCPs
            </PressLink>
          </li>
          <li className="shrink-0">
            <PressLink to="/s/$spaceId/settings/skills" params={params} className={settingsNavLink}>
              <FileTextIcon className="size-4" />
              Skills
            </PressLink>
          </li>
          <li className="shrink-0">
            <PressLink
              to="/s/$spaceId/settings/environments"
              params={params}
              className={settingsNavLink}
            >
              <HardDriveIcon className="size-4" />
              Environments
            </PressLink>
          </li>
          <li className="shrink-0">
            <PressLink
              to="/s/$spaceId/settings/workspaces"
              params={params}
              className={settingsNavLink}
            >
              <TerminalIcon className="size-4" />
              Workspaces
            </PressLink>
          </li>
          <li className="shrink-0">
            <PressLink to="/s/$spaceId/settings/memory" params={params} className={settingsNavLink}>
              <BrainIcon className="size-4" />
              Memory
            </PressLink>
          </li>
        </>
      }
    >
      {space && <Outlet />}
    </SettingsShell>
  );
}

// Its name, unless it is a person's own space named for them, the model and effort its new
// threads start with, and deleting it when it is not the primary space, or with its threads when
// it is a team member's own.
export function SpaceGeneral() {
  const { space } = useSettingsSpace();
  const me = useQuery(meQuery);
  if (!space) return null;
  const own = me.data?.org.kind === "team" && space.kind === "personal";
  return (
    <>
      <SettingsTitle
        title="General"
        description={`Settings for ${space.name} and the threads in it.`}
      />
      {!namedForPerson(space) && <SpaceName key={space.id} space={space} />}
      <SpaceModel space={space} />
      <SpaceAgentName key={space.agentName} space={space} />
      <SpaceInstructions spaceId={space.id} spaceName={space.name} />
      <AllowPublicArtifacts spaceId={space.id} />
      {(own || !space.primary) && <DeleteSpace space={space} own={own} />}
    </>
  );
}

// Who is in a shared space; a personal space has no members to set, so it opens General.
export function SpaceMembersPage() {
  const { spaceId, space } = useSettingsSpace();
  if (!space) return null;
  if (space.kind !== "shared") return <Navigate to="/s/$spaceId/settings" params={{ spaceId }} />;
  return <SpaceMembers space={space} />;
}

// The skills the agent has in the space's threads.
export function SpaceSkillsPage() {
  const { space } = useSettingsSpace();
  if (!space) return null;
  return <SpaceSkills spaceId={space.id} />;
}

// The machines the agent works on in the space.
export function SpaceHostsPage() {
  const { space } = useSettingsSpace();
  if (!space) return null;
  return <HostsPage scope={{ kind: "space", spaceId: space.id }} />;
}

// Threads' open workspaces on the space's own hosts.
export function SpaceWorkspacesPage() {
  const { space } = useSettingsSpace();
  if (!space) return null;
  return <WorkspacesPage scope={{ kind: "space", spaceId: space.id }} />;
}

// What the agent keeps for the space's later threads.
export function SpaceMemoryPage() {
  const { space } = useSettingsSpace();
  if (!space) return null;
  return <SpaceMemory spaceId={space.id} />;
}

// The agent's tools in the space's threads.
export function SpaceTools() {
  const { space } = useSettingsSpace();
  if (!space) return null;
  return (
    <>
      <SettingsTitle
        title="Tools and MCPs"
        description="What the agent can use in this space, and who has to approve it."
      />
      <SpaceToolsList
        spaceId={space.id}
        mcp={(toolsets) => (
          <McpServersCard
            scope={{ kind: "space", spaceId: space.id }}
            toolsets={toolsets}
            canManage
          />
        )}
      />
    </>
  );
}

const spaceServerRoute = getRouteApi("/_app/s/$spaceId/settings/tools/mcp/$serverId");

export function SpaceMcpServer() {
  const { spaceId, serverId } = spaceServerRoute.useParams();
  return <McpServerPage scope={{ kind: "space", spaceId }} serverId={serverId} />;
}
