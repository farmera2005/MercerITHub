"use client";

import { useState } from "react";
import { ReplyBox, type CannedOption } from "./reply-box";
import { Presence } from "./ticket-widgets";

/** The reply box and the collision warning, sharing whether this person is writing. */
export function WorkArea({
  ticketId,
  canNote,
  canned,
  agents,
  showPresence,
  placeholder,
}: {
  ticketId: string;
  canNote: boolean;
  canned: CannedOption[];
  agents: Array<{ id: string; name: string }>;
  showPresence: boolean;
  placeholder?: string;
}) {
  const [replying, setReplying] = useState(false);
  return (
    <div className="grid gap-2">
      {showPresence && <Presence ticketId={ticketId} replying={replying} />}
      <ReplyBox
        ticketId={ticketId}
        canNote={canNote}
        canned={canned}
        agents={agents}
        onReplyingChange={setReplying}
        placeholder={placeholder}
      />
    </div>
  );
}
