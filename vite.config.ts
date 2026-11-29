import { cpSync, readdirSync } from "node:fs";
import path from "node:path";

import devServer, { defaultOptions } from "@hono/vite-dev-server";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vite-plus";

const here = import.meta.dirname;

// Code reaches another folder by its @/ path, so the import boundaries below see every crossing.
// A feature reaches another through its service: only the entry point wires stores, and only the
// app mounts routes.
const storeOfAnother = {
  regex: "^@/server/[^/]+/([^/]+-)?store\\.ts$",
  message: "Use the feature's service; only the entry point wires stores.",
};
const routesOfAnother = {
  regex: "^@/server/[^/]+/routes\\.ts$",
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
  regex: "^@/server/[^/]+/|^@/server/(main|http|schema)\\.ts$",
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

// The rule for what wakes the agent later, of one kind, the other kind named.
function timedOrPosted(own: string, other: string) {
  return {
    files: [`src/server/${own}/**`],
    excludeFiles: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            outOfFolder,
            readModels,
            webCode,
            storeOfAnother,
            routesOfAnother,
            {
              group: [
                `@/server/${other}/**`,
                "@/server/execution/**",
                "@/server/subagents/**",
                "@/server/tasks/**",
                "@/server/threads/**",
                "!@/server/threads/schema.ts",
                "@/server/tools/**",
                "!@/server/tools/registry.ts",
                "@/server/calls/live.ts",
                "@/server/calls/live-store.ts",
                "@/server/calls/ask.ts",
              ],
              message: `The ${own} import neither the ${other}, threads, runs nor the agent but its tools' registry.`,
            },
          ],
        },
      ] as ["error", { patterns: Pattern[] }],
    },
  };
}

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
        const opener = path.join(here, "src/server/db/db.ts");
        const chunk = Object.values(bundle).find(
          (file) => file.type === "chunk" && file.moduleIds.includes(opener),
        );
        if (!chunk) throw new Error("No chunk of the server bundle opens the database.");
        const from = path.join(here, "src/server/db/migrations");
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
      "src/server/db/migrations/**",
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
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [outOfFolder, readModels, webCode, storeOfAnother, routesOfAnother],
            },
          ],
        },
      },
      {
        // The conversation engine in layers: the queue knows neither calls nor runs, calls know
        // the queue and not runs, and runs stand on both.
        files: ["src/server/queue/**"],
        excludeFiles: ["**/*.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                outOfFolder,
                readModels,
                webCode,
                storeOfAnother,
                routesOfAnother,
                {
                  regex: "^@/server/(calls|execution)/(?!schema\\.ts$)",
                  message: "The queue imports neither calls nor execution but their tables.",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["src/server/calls/**"],
        excludeFiles: ["**/*.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                outOfFolder,
                readModels,
                webCode,
                storeOfAnother,
                routesOfAnother,
                { regex: "^@/server/execution/", message: "Calls do not import execution." },
              ],
            },
          ],
        },
      },
      // Schedules and webhooks stand on the queue, access and sync: neither knows the other, a
      // thread's log, its runs or its agent but for the tools' registry.
      timedOrPosted("schedules", "webhooks"),
      timedOrPosted("webhooks", "schedules"),
      {
        // Sign-ins under way stand on the database, the kernel and sync alone.
        files: ["src/server/oauth/**"],
        excludeFiles: ["**/*.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                outOfFolder,
                readModels,
                webCode,
                {
                  group: [
                    "@/server/**",
                    "!@/server/db/**",
                    "!@/server/kernel/**",
                    "!@/server/sync/**",
                    "!@/server/oauth/**",
                  ],
                  message: "Sign-ins import the database, the kernel and sync alone.",
                },
              ],
            },
          ],
        },
      },
      {
        // What instances agree through stands on the database and the kernel alone.
        files: ["src/server/sync/**"],
        excludeFiles: ["**/*.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                outOfFolder,
                readModels,
                webCode,
                {
                  group: ["@/server/**", "!@/server/db/**", "!@/server/kernel/**"],
                  message: "Sync imports only the database and the kernel.",
                },
              ],
            },
          ],
        },
      },
      {
        // Systems are made in the order they depend on one another: nothing reads one made later.
        files: ["src/server/compose.ts"],
        rules: { "no-use-before-define": ["error", { variables: true, functions: false }] },
      },
      {
        // The platform knows no feature.
        files: ["src/server/kernel/**", "src/server/db/**"],
        excludeFiles: ["**/*.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                outOfFolder,
                readModels,
                webCode,
                { regex: "^@/server/", message: "The kernel and the database import no feature." },
              ],
            },
          ],
        },
      },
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
