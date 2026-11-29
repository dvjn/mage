// What deleting a space or an org asks of the hosts on it, inside the write that deletes it: their
// workspaces go first, their folders left on the machines, since their rows would keep the hosts
// from going with the rest through the tables' cascades. The app plugs in the hosts'.

import type { Db } from "@/server/platform/db/index.ts";

import type { SettingScope } from "./scope.ts";

export type ClearHosts = (tx: Pick<Db, "select" | "delete">, at: SettingScope) => Promise<void>;
