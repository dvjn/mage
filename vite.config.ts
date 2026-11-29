import { cpSync, readdirSync } from "node:fs";
import path from "node:path";

import devServer, { defaultOptions } from "@hono/vite-dev-server";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vite-plus";

import exceptions from "./src/server/subsystems.exceptions.json" with { type: "json" };
import { type Subsystem, subsystems } from "./src/server/subsystems.ts";

const here = import.meta.dirname;

// Code reaches another folder by its @/ path, so the import boundaries below see every crossing.
// A feature reaches another through its service: only the entry point wires stores, and only the
// app mounts routes.
const storeOfAnother = {
  regex: "^@/server/([^/]+/)?[^/]+/([^/]+-)?store\\.ts$",
  message: "Use the feature's service; only the entry point wires stores.",
};
const routesOfAnother = {
  regex: "^@/server/([^/]+/)?[^/]+/routes\\.ts$",
  message: "Only the app mounts a feature's routes.",
};
const outOfFolder = { regex: "^\\.\\./", message: "Import another folder's code by its @/ path." };
// What readers are shown is read by routes alone, which the app and the entry point mount.
const readModels = {
  group: ["@/server/views/**", "!@/server/views/schema.ts"],
  message: "Only the app, the entry point and routes read views.",
};
const webCode = { regex: "^@/web/", message: "Only the web client imports web code." };

// The client reaches the server only through the API, typed by its routes. Every rule on web code
// repeats this, since an override's rule replaces an earlier one's.
const serverApiType = {
  name: "@/server/app.ts",
  allowTypeImports: true,
  message: "The web client takes only the Api type from the server.",
};
const serverCode = {
  regex: "^@/server/[^/]+/|^@/server/(main|schema)\\.ts$",
  message: "The web client imports only web code and shared/.",
};
// One shared component per job: a feature uses it, and only it may use the parts it is made of.
type RestrictedPath = { name: string; importNames?: string[]; message: string };
const sharedParts: RestrictedPath[] = [
  {
    name: "@/web/components/ui/dialog",
    importNames: ["DialogContent"],
    message: "Dialogs go through ResponsiveDialog, so they become sheets on phones.",
  },
  {
    name: "@/web/components/ui/sheet",
    importNames: ["SheetContent"],
    message: "Dialogs go through ResponsiveDialog, so they become sheets on phones.",
  },
  {
    name: "lucide-react",
    importNames: [
      "Ellipsis",
      "EllipsisIcon",
      "EllipsisVertical",
      "EllipsisVerticalIcon",
      "MoreHorizontal",
      "MoreHorizontalIcon",
      "MoreVertical",
      "MoreVerticalIcon",
    ],
    message: "An object's More button and menu is MoreMenu; do not draw your own.",
  },
  {
    name: "@/web/components/ui/empty",
    message: "An empty list is said through EmptyState.",
  },
];
type Pattern = { regex: string; message: string } | { group: string[]; message: string };
// The rule for web code: the client's boundaries, and the shared parts unless the code is one of
// them.
function webImports(
  ...patterns: Pattern[]
): ["error", { paths: RestrictedPath[]; patterns: Pattern[] }] {
  return ["error", { paths: [serverApiType, ...sharedParts], patterns: [serverCode, ...patterns] }];
}
// Web code may import only the given web folders.
function onlyWeb(folders: string[], message: string): Pattern {
  return { group: ["@/web/**", ...folders.map((folder) => `!@/web/${folder}/**`)], message };
}

// The web client's layers; every other folder is a feature.
const webLayers = ["api", "app", "components", "hooks", "icons", "lib", "public", "shell"];
const webFeatures = readdirSync(path.join(here, "src/web"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !webLayers.includes(entry.name))
  .map((entry) => entry.name);
// The shared components and the primitives they are made of.
const sharedPartFiles = [
  "src/web/components/ui/**",
  "src/web/components/responsive-dialog.tsx",
  "src/web/components/more-menu.tsx",
  "src/web/components/page-states.tsx",
];

// Every server file keeps to these, and the folders that stand on less to their own instead.
const nearby: Pattern[] = [outOfFolder, readModels, webCode];
const serverPatterns: Pattern[] = [...nearby, storeOfAnother, routesOfAnother];
// What wakes the agent later, of one kind, the other kind named: neither knows the other, a
// thread's log, its runs or its agent but for the tools' registry and the notices it is told.
function timedOrPosted(own: string, other: string): Pattern[] {
  return [
    ...serverPatterns,
    {
      group: [
        `@/server/${other}/**`,
        "@/server/execution/**",
        "@/server/subagents/**",
        "@/server/tasks/**",
        "@/server/threads/**",
        "@/server/journal/**",
        "!@/server/journal/thread/schema.ts",
        "!@/server/journal/notices/index.ts",
        "@/server/policy/rules/**",
        "!@/server/capabilities/tools/registry.ts",
        "@/server/calls/live.ts",
        "@/server/calls/live-store.ts",
        "@/server/calls/ask.ts",
      ],
      message: `The ${own} import neither the ${other}, threads, runs nor the agent but its tools' registry.`,
    },
  ];
}
// The platform knows no feature.
const platformPatterns: Pattern[] = [
  ...nearby,
  { regex: "^@/server/", message: "The kernel and the database import no feature." },
];
const folderPatterns: Record<string, Pattern[]> = {
  // The conversation engine in layers: the queue knows neither calls nor runs, calls know the
  // queue and not runs, and runs stand on both.
  queue: [
    ...serverPatterns,
    {
      regex: "^@/server/(calls|execution)/(?!schema\\.ts$)",
      message: "The queue imports neither calls nor execution but their tables.",
    },
  ],
  calls: [
    ...serverPatterns,
    { regex: "^@/server/execution/", message: "Calls do not import execution." },
  ],
  schedules: timedOrPosted("schedules", "webhooks"),
  webhooks: timedOrPosted("webhooks", "schedules"),
  // Sign-ins under way stand on the database, the kernel and sync alone.
  "tenancy/oauth": [
    ...nearby,
    {
      group: [
        "@/server/**",
        "!@/server/platform/db/**",
        "!@/server/platform/kernel/**",
        "!@/server/platform/sync/**",
        "!@/server/tenancy/oauth/**",
      ],
      message: "Sign-ins import the database, the kernel and sync alone.",
    },
  ],
  // What instances agree through stands on the database and the kernel alone.
  "platform/sync": [
    ...nearby,
    {
      group: ["@/server/**", "!@/server/platform/db/**", "!@/server/platform/kernel/**"],
      message: "Sync imports only the database and the kernel.",
    },
  ],
  "platform/kernel": platformPatterns,
  "platform/db": platformPatterns,
};

// The server's subsystems by rank: a file imports no higher rank but the imports listed in
// subsystems.exceptions.json, which the architecture test keeps from growing; table files may
// import each other's tables at any rank. Each table path's files get their folder's patterns and
// this rule, the narrower path's override after the wider one's. The rule is a group of globs,
// since a pattern's regex with a lookahead is dropped without a word.
const held = subsystems
  .flatMap((subsystem) => subsystem.paths.map((at) => ({ at, subsystem })))
  .sort((a, b) => a.at.split("/").length - b.at.split("/").length);
const topRank = Math.max(...subsystems.map((subsystem) => subsystem.rank));
const isFolder = (at: string) => !at.endsWith(".ts");
const isTable = (at: string) => path.posix.basename(at) === "schema.ts";
const folderOf = (at: string) => (isFolder(at) ? at : path.posix.dirname(at).replace(/^\.$/, ""));
function subsystemOf(file: string): Subsystem {
  return held.findLast(({ at }) => file === at || file.startsWith(`${at}/`))!.subsystem;
}
const holds = (wider: string, at: string) => at === wider || at.startsWith(`${wider}/`);
// A table path as an import spells it, from anywhere and, when it is inside `folder`, from there.
function spellings(at: string, folder: string): string[] {
  const glob = isFolder(at) ? `${at}/**` : at;
  const near = glob.startsWith(`${folder}/`) ? [`./${glob.slice(folder.length + 1)}`] : [];
  return [`@/server/${glob}`, ...near];
}
// The rank rule for files under `folder`, past the imports they are allowed. The last glob that
// matches decides, as the longest table path does: each path is barred if its rank is higher, and
// let through again if not.
function rankPattern(subsystem: Subsystem, folder: string, allowed: string[], table: boolean) {
  // Letting a path through does something only inside a wider path barred before it, and a file
  // let through for nothing would let it through the folder's own rule as well, so a path of this
  // rank or lower is named only inside a barred one.
  const barred = held.flatMap(({ at, subsystem: holder }, index) => {
    const higher = holder.rank > subsystem.rank;
    const inBarred = held
      .slice(0, index)
      .some((wider) => wider.subsystem.rank > subsystem.rank && holds(wider.at, at));
    if (!higher && !inBarred) return [];
    return spellings(at, folder).map((glob) => (higher ? glob : `!${glob}`));
  });
  const through = [
    ...allowed.flatMap((at) => spellings(at, folder)),
    ...(table ? ["@/server/**/schema.ts", "./schema.ts"] : []),
  ];
  return {
    group: [...barred, ...through.map((glob) => `!${glob}`)],
    message: `The ${subsystem.name} subsystem imports only its own and lower ranks (src/server/subsystems.ts).`,
  };
}
// The folder whose own boundaries hold for the file: the longest one named that holds it.
function folderKeyOf(file: string) {
  return Object.keys(folderPatterns)
    .filter((key) => file === key || file.startsWith(`${key}/`))
    .sort((a, b) => b.length - a.length)[0];
}
function serverImports(file: string, allowed: string[], table: boolean) {
  const subsystem = subsystemOf(file);
  const patterns = [
    ...(folderPatterns[folderKeyOf(file) ?? ""] ?? serverPatterns),
    rankPattern(subsystem, folderOf(file), allowed, table),
  ];
  return { "no-restricted-imports": ["error", { patterns }] as ["error", { patterns: Pattern[] }] };
}
// The paths whose files get an override of their own: each table path, and each folder with
// boundaries of its own inside one, the narrower after the wider.
const ruled = [
  ...held.map(({ at }) => at),
  ...Object.keys(folderPatterns).filter((key) => !held.some(({ at }) => at === key)),
]
  .map((at) => ({ at, subsystem: subsystemOf(at) }))
  .sort((a, b) => a.at.split("/").length - b.at.split("/").length);
const rankOverrides = [
  ...ruled
    .filter(({ subsystem }) => subsystem.rank < topRank)
    .flatMap(({ at }) => {
      const files = [isFolder(at) ? `src/server/${at}/**` : `src/server/${at}`];
      const tables = isFolder(at) ? [`src/server/${at}/**/schema.ts`] : isTable(at) ? files : [];
      return [
        ...(isTable(at)
          ? []
          : [
              {
                files,
                excludeFiles: ["**/*.test.ts", "**/schema.ts"],
                rules: serverImports(at, [], false),
              },
            ]),
        ...(tables.length > 0 ? [{ files: tables, rules: serverImports(at, [], true) }] : []),
      ];
    }),
  ...Object.entries(
    Object.values<Record<string, string[]>>(exceptions.upward).reduce<Record<string, string[]>>(
      (byFile, listed) => {
        for (const [file, targets] of Object.entries(listed)) {
          byFile[file] = [...(byFile[file] ?? []), ...targets];
        }
        return byFile;
      },
      {},
    ),
  ).map(([file, allowed]) => ({
    files: [`src/server/${file}`],
    rules: serverImports(file, allowed, isTable(file)),
  })),
];

export default defineConfig({
  root: path.join(here, "src/web"),
  resolve: {
    alias: { "@": path.join(here, "src") },
  },
  server: { port: 4783 },
  define: { __BUILD_ID__: JSON.stringify(new Date().toISOString()) },
  build: {
    outDir: path.join(here, "dist/web"),
    emptyOutDir: true,
  },
  // A build covers every environment: the client above and this server bundle.
  builder: {},
  environments: {
    ssr: {
      build: {
        outDir: path.join(here, "dist/server"),
        emptyOutDir: true,
        sourcemap: true,
        rolldownOptions: { input: path.join(here, "src/server/main.ts") },
      },
    },
  },
  plugins: [
    // The Rust React Compiler memoises components and hooks at build time.
    react({ compiler: true }),
    tailwindcss(),
    // A service worker keeps the client's own files, so it opens without a network; each build's
    // replaces the last one's as soon as it is seen. It never answers for the API.
    ...VitePWA({
      registerType: "autoUpdate",
      manifest: false,
      workbox: {
        globPatterns: ["**/*.{html,js,css,svg,woff2}"],
        // The unminified build the journeys run on is over the default 2 MiB for the main chunk.
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api(\/|$)/],
      },
    }).map((plugin) => ({
      ...plugin,
      applyToEnvironment: (environment: { name: string }) => environment.name === "client",
    })),
    {
      // The server bundle applies migrations from the folder next to the code that opens the
      // database, wherever the bundler put it.
      name: "copy-migrations",
      applyToEnvironment: (environment) => environment.name === "ssr",
      writeBundle(output, bundle) {
        const opener = path.join(here, "src/server/platform/db/db.ts");
        const chunk = Object.values(bundle).find(
          (file) => file.type === "chunk" && file.moduleIds.includes(opener),
        );
        if (!chunk) throw new Error("No chunk of the server bundle opens the database.");
        const from = path.join(here, "src/server/platform/db/migrations");
        const to = path.join(output.dir!, path.dirname(chunk.fileName), "migrations");
        cpSync(from, to, { recursive: true });
      },
    },
    devServer({
      entry: path.join(here, "src/server/main.ts"),
      // Hono answers /api and artifact pages; everything else falls through to Vite.
      exclude: [/^(?!\/(api|_a)(\/|$|\?))/, ...defaultOptions.exclude],
      injectClientScript: false,
    }),
  ],
  // Migrations, the vendored marks, the contract snapshot and what the thread fixtures fold into
  // are written by tools, as they write them.
  fmt: {
    ignorePatterns: [
      "src/server/platform/db/migrations/**",
      "src/web/icons/marks.ts",
      "src/shared/contract.snapshot.json",
      "src/shared/fixtures/golden/**",
    ],
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        // Shared code is the contract between the web client and the server, and needs neither.
        files: ["src/shared/**"],
        excludeFiles: ["**/*.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                outOfFolder,
                { regex: "^@/(server|web)/", message: "Shared code imports only shared code." },
              ],
            },
          ],
        },
      },
      {
        files: ["src/web/**"],
        rules: { "no-restricted-imports": webImports() },
      },
      {
        // Components know nothing of Mage, so any app could take them.
        files: ["src/web/components/**"],
        rules: {
          "no-restricted-imports": webImports(
            onlyWeb(
              ["components", "lib", "hooks", "icons"],
              "Components import only components, lib, hooks and icons.",
            ),
          ),
        },
      },
      {
        // The parts the shared components are made of, which only they and the primitives use.
        files: sharedPartFiles,
        rules: {
          "no-restricted-imports": [
            "error",
            {
              paths: [serverApiType],
              patterns: [
                serverCode,
                onlyWeb(
                  ["components", "lib", "hooks", "icons"],
                  "Components import only components, lib, hooks and icons.",
                ),
              ],
            },
          ],
        },
      },
      {
        // The shell is Mage's chrome and page vocabulary, and holds no feature's data.
        files: ["src/web/shell/**"],
        rules: {
          "no-restricted-imports": webImports(
            onlyWeb(
              ["components", "lib", "hooks", "icons", "api", "shell"],
              "The shell imports only components, lib, hooks, icons, api and shell.",
            ),
          ),
        },
      },
      {
        files: ["src/web/lib/**", "src/web/hooks/**"],
        rules: {
          "no-restricted-imports": webImports(
            onlyWeb(["lib", "hooks"], "Lib and hooks import only lib and hooks."),
          ),
        },
      },
      // Only the app wires features together; a feature may read another's queries, but not change
      // its data.
      ...webFeatures.map((feature) => ({
        files: [`src/web/${feature}/**`],
        rules: {
          "no-restricted-imports": webImports(
            { group: ["@/web/app/**"], message: "Features never import the app's wiring." },
            {
              group: ["@/web/*/mutations", `!@/web/${feature}/mutations`],
              message: "Use another feature's queries, not its mutations.",
            },
          ),
        },
      })),
      {
        // A feature reaches another through its service: only the entry point wires stores, and
        // only the app mounts routes.
        files: ["src/server/**"],
        excludeFiles: [
          "src/server/main.ts",
          "src/server/compose.ts",
          "src/server/app.ts",
          "src/server/testing/**",
          "**/*.test.ts",
        ],
        rules: { "no-restricted-imports": ["error", { patterns: serverPatterns }] },
      },
      {
        // Systems are made in the order they depend on one another: nothing reads one made later.
        files: ["src/server/compose.ts"],
        rules: { "no-use-before-define": ["error", { variables: true, functions: false }] },
      },
      // Each folder's own boundaries and its subsystem's rank, for every file below the app.
      ...rankOverrides,
    ],
  },
  test: {
    root: here,
    // A test's Postgres runs inside its process, a statement at a time, and a scenario with an
    // agent in it makes a few thousand of them.
    testTimeout: 15_000,
    // Unit tests touch no database; integration tests each open their own, from a migrated
    // database made once for the run.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "mock/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/*.integration.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["src/**/*.integration.test.ts", "mock/**/*.integration.test.ts"],
          globalSetup: [path.join(here, "src/server/testing/global-setup.ts")],
          // Query counting hooks the Postgres driver before anything loads it.
          setupFiles: [path.join(here, "src/server/testing/tracing.ts")],
        },
      },
    ],
  },
});
