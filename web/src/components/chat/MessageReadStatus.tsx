"use client";

import { CheckCheck } from "lucide-react";
import { useMemo } from "react";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { initials } from "@/lib/format";
import {
  isPlaceholderName,
  mergeMessageReads,
  publicInternalMediaUrl,
  type InternalChatMessageRead,
  type InternalChatParticipant,
} from "@/lib/internal-chat";

const MAX_VISIBLE_GROUP_AVATARS = 3;

function viewerDisplayName(user?: InternalChatParticipant | null): string {
  const name = (user?.name || "").trim();
  if (name && !isPlaceholderName(name)) return name;
  return "Colaborador";
}

function formatReadClock(value?: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function MessageReadStatus({
  isGroup,
  mine,
  isDeleted,
  senderId,
  reads,
  participants,
}: {
  isGroup: boolean;
  mine: boolean;
  isDeleted?: boolean;
  senderId?: number | null;
  reads?: InternalChatMessageRead[];
  participants?: InternalChatParticipant[];
}) {
  const viewers = useMemo(
    () =>
      mergeMessageReads(reads, undefined, {
        senderId,
        participants,
      }),
    [participants, reads, senderId],
  );

  if (isDeleted) return null;

  if (!isGroup) {
    if (!mine) return null;
    const viewed = viewers.length > 0;
    const readClock = viewed ? formatReadClock(viewers[0]?.readAt) : "";
    const label = viewed
      ? readClock
        ? `Visualizada às ${readClock}`
        : "Visualizada"
      : "Não visualizada";

    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="inline-flex shrink-0 items-center"
            aria-label={label}
          >
            <CheckCheck
              strokeWidth={2.4}
              className={cn(
                "h-3.5 w-3.5 shrink-0 transition-colors",
                viewed
                  ? "text-[#4ade80] drop-shadow-[0_0_1px_rgba(0,0,0,0.3)]"
                  : "text-slate-300/85",
              )}
            />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="px-2.5 py-1 text-[11px]">
          {label}
        </TooltipContent>
      </Tooltip>
    );
  }

  if (viewers.length === 0) return null;

  const recentViewers = viewers.slice(0, MAX_VISIBLE_GROUP_AVATARS);
  const overflowViewers = viewers.slice(MAX_VISIBLE_GROUP_AVATARS);

  return (
    <AvatarGroup
      aria-label={`Visualizada por ${viewers.length} ${viewers.length === 1 ? "pessoa" : "pessoas"}`}
      className={cn(
        "-space-x-1.5",
        mine
          ? "*:data-[slot=avatar]:ring-[1.5px] *:data-[slot=avatar]:ring-brand"
          : "*:data-[slot=avatar]:ring-[1.5px] *:data-[slot=avatar]:ring-surface",
      )}
    >
      {recentViewers.map((entry, idx) => {
        const name = viewerDisplayName(entry.user);
        const src = publicInternalMediaUrl(entry.user.avatar);
        const clock = formatReadClock(entry.readAt);
        return (
          <Tooltip key={entry.user.id ?? idx}>
            <TooltipTrigger asChild>
              <Avatar
                className="size-5 cursor-default bg-neutral-800"
                style={{ zIndex: idx + 1 }}
              >
                {src ? <AvatarImage src={src} alt={name} /> : null}
                <AvatarFallback className="bg-neutral-700 text-[8px] font-semibold text-white">
                  {initials(name)}
                </AvatarFallback>
              </Avatar>
            </TooltipTrigger>
            <TooltipContent side="top" className="px-2.5 py-1 text-[11px]">
              {clock ? `${name} · ${clock}` : name}
            </TooltipContent>
          </Tooltip>
        );
      })}
      {overflowViewers.length > 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <AvatarGroupCount
              tabIndex={0}
              style={{ zIndex: recentViewers.length + 1 }}
              aria-label={`Mais ${overflowViewers.length} ${overflowViewers.length === 1 ? "visualização" : "visualizações"}`}
              className={cn(
                "size-5 cursor-default bg-neutral-800 px-0.5 text-[9px] font-semibold leading-none text-neutral-200 ring-[1.5px]",
                mine ? "ring-brand" : "ring-surface",
              )}
            >
              +{overflowViewers.length}
            </AvatarGroupCount>
          </TooltipTrigger>
          <TooltipContent side="top" className="px-2.5 py-1.5 text-[11px]">
            <div className="flex flex-col gap-0.5">
              {overflowViewers.map((entry, idx) => {
                const name = viewerDisplayName(entry.user);
                const clock = formatReadClock(entry.readAt);
                return (
                  <span key={entry.user.id ?? idx} className="whitespace-nowrap">
                    {clock ? `${name} · ${clock}` : name}
                  </span>
                );
              })}
            </div>
          </TooltipContent>
        </Tooltip>
      ) : null}
    </AvatarGroup>
  );
}
