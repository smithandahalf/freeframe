"use client";

/**
 * The project's own header at the top of its folder list (fork, after
 * Frame.io): its picture, name and member count, and a menu of what you do
 * to the project itself.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronsUpDown, Clapperboard, FileText, Link2, FolderHeart, FolderPlus, Link as LinkIcon, Settings, Trash2, Users } from "lucide-react";
import { DotsMenu, MenuAction, MenuSeparator } from "@/components/shared/item-menu";
import { copyToClipboard } from "@/lib/utils";
import { withBasePath } from "@/lib/base-path";
import type { Project } from "@/types";
import { publicOrigin } from '@/lib/public-url'

function ProjectPicture({ project, size }: { project: Project | undefined; size: number }) {
  const initials = (project?.name ?? "")
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      className="flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-bg-tertiary text-xs font-semibold text-text-secondary"
      style={{ width: size, height: size }}
    >
      {project?.poster_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={project.poster_url} alt="" className="h-full w-full object-cover" />
      ) : (
        initials || "·"
      )}
    </span>
  );
}

function members(n: number | undefined) {
  if (n === undefined) return "";
  return `${n} ${n === 1 ? "Member" : "Members"}`;
}

export function ProjectHeader({
  project,
  memberCount,
  canEdit,
  canManage,
  onNewFolder,
}: {
  project: Project | undefined;
  memberCount: number | undefined;
  /** Editors and owners: New Folder, New Collection. */
  canEdit: boolean;
  /** Owners: Manage Members, Settings, Delete. */
  canManage: boolean;
  onNewFolder?: () => void;
}) {
  const router = useRouter();
  const id = project?.id;
  const settings = id ? `/settings/projects/${id}` : "";

  const items = (
    <>
      <div className="flex items-center gap-3 px-2.5 pb-2.5 pt-1.5">
        <ProjectPicture project={project} size={36} />
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-text-primary">{project?.name}</p>
          <p className="text-[11px] text-text-tertiary">{members(memberCount)}</p>
        </div>
      </div>
      <MenuSeparator />
      <MenuAction
        icon={LinkIcon}
        immediate
        onSelect={() => {
          if (id) void copyToClipboard(`${publicOrigin()}${withBasePath(`/projects/${id}`)}`);
        }}
      >
        Copy Project URL
      </MenuAction>
      <MenuAction icon={FileText} onSelect={() => id && router.push(`/projects/${id}/scripts`)}>
        Scripts
      </MenuAction>
      {canEdit && (
        <MenuAction icon={Link2} onSelect={() => id && router.push(`/projects/${id}/tracker-links`)}>
          Tracker Links &amp; History
        </MenuAction>
      )}
      <MenuAction icon={Clapperboard} onSelect={() => id && router.push(`/projects/${id}/titles`)}>
        Titles &amp; Credits
      </MenuAction>
      {canManage && (
        <MenuAction icon={Users} onSelect={() => router.push(`${settings}?tab=people`)}>
          Manage Members
        </MenuAction>
      )}
      {canEdit && (
        <>
          <MenuSeparator />
          {onNewFolder && (
            <MenuAction icon={FolderPlus} onSelect={onNewFolder}>
              New Folder
            </MenuAction>
          )}
          <MenuAction icon={FolderHeart} onSelect={() => id && router.push(`/projects/${id}/collections`)}>
            New Collection
          </MenuAction>
        </>
      )}
      {canManage && (
        <>
          <MenuSeparator />
          <MenuAction icon={Settings} onSelect={() => router.push(settings)}>
            Project Settings
          </MenuAction>
          <MenuSeparator />
          <MenuAction icon={Trash2} danger onSelect={() => router.push(`${settings}?tab=danger`)}>
            Delete
          </MenuAction>
        </>
      )}
    </>
  );

  return (
    <div className="flex items-center gap-3 px-3 pb-1 pt-3">
      <ProjectPicture project={project} size={40} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-medium text-text-primary">{project?.name ?? "…"}</p>
        <p className="text-[12px] text-text-tertiary">{members(memberCount)}</p>
      </div>
      <DotsMenu items={items} align="start">
        <button
          type="button"
          aria-label="Project menu"
          title="Project menu"
          className="flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-primary"
        >
          <ChevronsUpDown className="h-4 w-4" />
        </button>
      </DotsMenu>
    </div>
  );
}
