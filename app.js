#!/usr/bin/env node
const repl = require("pretty-repl");
const path = require("path");
const fs = require("fs");
const util = require("util");
const url = require("url");
const chalk = require("chalk");

// Load .env from cwd if it exists (existing env vars take precedence)
const envPath = path.join(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  const parsed = util.parseEnv(fs.readFileSync(envPath, "utf-8"));
  for (const [key, val] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

const { options } = require("./setupCLI");
const { createAIFunction } = require("./aiHelper");

/**
 * Parses the Prisma schema to find the generator output path.
 */
function getGeneratorOutputFromSchema(schemaPath) {
  try {
    if (!fs.existsSync(schemaPath)) return null;
    const content = fs.readFileSync(schemaPath, "utf-8");
    const match = content.match(
      /generator\s+\w+\s*\{[^}]*output\s*=\s*"([^"]+)"[^}]*\}/s
    );
    if (match) {
      const outputPath = match[1];
      return path.isAbsolute(outputPath)
        ? outputPath
        : path.resolve(path.dirname(schemaPath), outputPath);
    }
  } catch (_) {}
  return null;
}

/**
 * Detects the Prisma version and generated client output directory.
 * Returns { version: 6|7, generatedDir?, p6ClientPath? }
 */
function detectPrismaSetup(clientOption, schemaPath) {
  const resolvedSchemaPath = path.isAbsolute(schemaPath)
    ? schemaPath
    : path.join(process.cwd(), schemaPath);

  // If user provided explicit --client, check if it looks like Prisma 6 or 7
  if (clientOption) {
    const resolvedClient = path.isAbsolute(clientOption)
      ? clientOption
      : path.join(process.cwd(), clientOption);
    // If it points to node_modules/@prisma/client, treat as Prisma 6
    if (resolvedClient.includes("node_modules/@prisma/client")) {
      return { version: 6, p6ClientPath: resolvedClient };
    }
    // Otherwise treat as a Prisma 7 generated output directory
    // The user passes the <output>/client path, so parent dir is the output
    return { version: 7, generatedDir: path.dirname(resolvedClient) };
  }

  // Auto-detect: check schema for generator output (Prisma 7 indicator)
  const generatorOutput = getGeneratorOutputFromSchema(resolvedSchemaPath);
  if (generatorOutput && fs.existsSync(generatorOutput)) {
    return { version: 7, generatedDir: generatorOutput };
  }

  // Try Prisma 6 default
  const p6Path = path.join(process.cwd(), "node_modules/@prisma/client");
  if (fs.existsSync(p6Path)) {
    return { version: 6, p6ClientPath: p6Path };
  }

  // Try common Prisma 7 output locations as fallback
  const commonOutputDirs = [
    "generated/prisma",
    "src/generated/prisma",
    "prisma/generated",
    "app/generated/prisma",
  ];
  for (const dir of commonOutputDirs) {
    const fullPath = path.join(process.cwd(), dir);
    if (fs.existsSync(fullPath)) {
      return { version: 7, generatedDir: fullPath };
    }
  }

  console.log(
    chalk.yellow(
      "Could not auto-detect Prisma client. Use --client to specify the path.\n" +
      "  Prisma 6: npx prisma-ai-console --client ./node_modules/@prisma/client\n" +
      "  Prisma 7: npx prisma-ai-console --client ./generated/prisma/client"
    )
  );
  return { version: 6, p6ClientPath: p6Path };
}

/**
 * Reads the datasource provider (postgresql, mysql, sqlite, ...) from the schema.
 */
function getProviderFromSchema(schemaPath) {
  try {
    const content = fs.readFileSync(schemaPath, "utf-8");
    const match = content.match(
      /datasource\s+\w+\s*\{[^}]*provider\s*=\s*"([^"]+)"[^}]*\}/s
    );
    if (match) return match[1] === "postgres" ? "postgresql" : match[1];
  } catch (_) {}
  return null;
}

/**
 * Reads the major version of an installed package directory, or null.
 */
function getPackageMajor(pkgDir) {
  try {
    const { version } = JSON.parse(
      fs.readFileSync(path.join(pkgDir, "package.json"), "utf-8")
    );
    return parseInt(version.split(".")[0], 10);
  } catch (_) {
    return null;
  }
}

/**
 * Extracts a balanced-brace block starting at the given index in content.
 */
function extractBalancedBlock(content, startIdx) {
  const braceStart = content.indexOf("{", startIdx);
  if (braceStart === -1) return null;
  let depth = 0;
  for (let i = braceStart; i < content.length; i++) {
    if (content[i] === "{") depth++;
    else if (content[i] === "}") {
      depth--;
      if (depth === 0) return content.substring(braceStart, i + 1);
    }
  }
  return null;
}

/**
 * Driver adapters by database provider, in priority order.
 * `makeArgs` builds the constructor arguments from DATABASE_URL.
 */
const ADAPTER_MAP = {
  postgresql: [
    { pkg: "@prisma/adapter-pg", makeArgs: (url) => [{ connectionString: url }] },
    { pkg: "@prisma/adapter-neon", makeArgs: (url) => [{ connectionString: url }] },
  ],
  mysql: [
    // The mariadb driver only accepts the mariadb:// scheme
    { pkg: "@prisma/adapter-mariadb", makeArgs: (url) => [url.replace(/^mysql:/, "mariadb:")] },
    { pkg: "@prisma/adapter-planetscale", makeArgs: (url) => [{ url }] },
  ],
  sqlite: [
    { pkg: "@prisma/adapter-better-sqlite3", makeArgs: (url) => [{ url }] },
    { pkg: "@prisma/adapter-libsql", makeArgs: (url) => [{ url }] },
  ],
  sqlserver: [
    { pkg: "@prisma/adapter-mssql", makeArgs: (url) => [url] },
  ],
};
ADAPTER_MAP.cockroachdb = ADAPTER_MAP.postgresql;

/**
 * Finds the installed driver adapter for the provider and instantiates it.
 */
function createAdapter(provider, projectDir) {
  const candidates = ADAPTER_MAP[provider] || ADAPTER_MAP.postgresql;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.log(
      chalk.red("DATABASE_URL environment variable is required for Prisma 7.")
    );
    process.exit(1);
  }

  for (const { pkg, makeArgs } of candidates) {
    let mod;
    try {
      mod = require(path.join(projectDir, "node_modules", pkg));
    } catch (_) {
      continue;
    }
    // Each adapter exports a class like PrismaPg, PrismaMariaDb, PrismaBetterSqlite3, ...
    const AdapterClass = Object.values(mod).find(
      (v) => typeof v === "function" && v.name && v.name.startsWith("Prisma")
    );
    if (AdapterClass) {
      console.log(chalk.green(`Using adapter: ${pkg}`));
      return new AdapterClass(...makeArgs(connectionString));
    }
  }

  console.log(
    chalk.red(
      `No compatible driver adapter found for provider "${provider}".\n` +
      `Please install one: npm install ${candidates[0].pkg}`
    )
  );
  process.exit(1);
}

/**
 * Loads PrismaClient from node_modules (`prisma-client-js` generator).
 * Prisma 7+ requires a driver adapter even with this generator.
 */
function loadClassicClient(clientPath, schemaPath) {
  const { PrismaClient, Prisma } = require(clientPath);
  const major = getPackageMajor(clientPath);
  if (major !== null && major >= 7) {
    const provider = getProviderFromSchema(schemaPath) || "postgresql";
    const adapter = createAdapter(provider, process.cwd());
    return { prisma: new PrismaClient({ adapter }), Prisma };
  }
  return { prisma: new PrismaClient(), Prisma };
}

/**
 * Fallback loader for the Prisma 7 `prisma-client` generator: extracts the config
 * from the generated internal/class.ts and builds the client class through the
 * @prisma/client runtime. Used when the generated TypeScript can't be imported
 * natively (e.g. custom importFileExtension or older Node versions).
 */
function loadPrisma7ClassLegacy(generatedDir) {
  const projectDir = process.cwd();
  const classFile = path.join(generatedDir, "internal/class.ts");

  if (!fs.existsSync(classFile)) {
    console.log(
      chalk.red(
        `Prisma 7 generated class not found at: ${classFile}\n` +
        "Run 'npx prisma generate' first."
      )
    );
    process.exit(1);
  }

  const content = fs.readFileSync(classFile, "utf-8");

  // 1. Extract the base config object
  const configStart = content.indexOf("const config");
  const configBlock = extractBalancedBlock(content, configStart);
  if (!configBlock) {
    console.log(chalk.red("Failed to parse Prisma 7 generated config."));
    process.exit(1);
  }
  const config = eval("(" + configBlock + ")");

  // 2. Apply config.runtimeDataModel (assigned separately as JSON.parse)
  const rdmMatch = content.match(
    /config\.runtimeDataModel\s*=\s*(JSON\.parse\([^)]+\))/
  );
  if (rdmMatch) {
    config.runtimeDataModel = eval(rdmMatch[1]);
  }

  // 3. Apply config.parameterizationSchema
  const psStart = content.indexOf("config.parameterizationSchema");
  if (psStart > -1) {
    const psBlock = extractBalancedBlock(content, psStart);
    if (psBlock) config.parameterizationSchema = eval("(" + psBlock + ")");
  }

  // 4. Set up compilerWasm using the project's runtime
  const provider = config.activeProvider;
  const wasmProvider =
    provider === "cockroachdb" ? "postgresql" : provider;
  const runtimeDir = path.join(
    projectDir,
    "node_modules/@prisma/client/runtime"
  );

  config.compilerWasm = {
    getRuntime: () =>
      require(
        path.join(
          runtimeDir,
          `query_compiler_fast_bg.${wasmProvider}.js`
        )
      ),
    getQueryCompilerWasmModule: async () => {
      const wasmPath = path.join(
        runtimeDir,
        `query_compiler_fast_bg.${wasmProvider}.wasm-base64.mjs`
      );
      const { wasm } = await import(wasmPath);
      return new WebAssembly.Module(Buffer.from(wasm, "base64"));
    },
    importName: "./query_compiler_fast_bg.js",
  };

  // 5. Load runtime and create PrismaClient class
  const runtime = require(
    path.join(projectDir, "node_modules/@prisma/client/runtime/client")
  );
  const PrismaClient = runtime.getPrismaClient(config);

  return { PrismaClient, provider };
}

/**
 * Loads PrismaClient for the Prisma 7 `prisma-client` generator.
 * Imports the generated client.ts natively (Node >= 22.18 strips types),
 * falling back to the legacy class.ts parser if that fails.
 */
async function loadPrisma7(generatedDir, schemaPath) {
  const clientFile = path.join(generatedDir, "client.ts");
  let PrismaClient, Prisma, provider;

  if (fs.existsSync(clientFile)) {
    try {
      // Silence the one-off type-stripping ExperimentalWarning on older Node
      const origEmit = process.emitWarning;
      process.emitWarning = (w, ...rest) =>
        String(w).includes("Type Stripping") ? undefined : origEmit.call(process, w, ...rest);
      try {
        ({ PrismaClient, Prisma } = await import(url.pathToFileURL(clientFile).href));
      } finally {
        process.emitWarning = origEmit;
      }
    } catch (err) {
      if (process.env.DEBUG) console.log(chalk.gray(`Native import failed: ${err.message}`));
    }
  }

  if (!PrismaClient) {
    ({ PrismaClient, provider } = loadPrisma7ClassLegacy(generatedDir));
  }
  provider = provider || getProviderFromSchema(schemaPath) || "postgresql";

  const adapter = createAdapter(provider, process.cwd());
  console.log(chalk.green("Prisma 7 client loaded successfully"));
  return { prisma: new PrismaClient({ adapter }), Prisma };
}

// --- Main ---

async function main() {
  const schemaPath = path.isAbsolute(options.schema)
    ? options.schema
    : path.join(process.cwd(), options.schema);
  const setup = detectPrismaSetup(options.client, options.schema);

  let loaded;
  if (setup.version === 7) {
    console.log(chalk.cyan(`Detected Prisma 7 at: ${setup.generatedDir}`));
    loaded = await loadPrisma7(setup.generatedDir, schemaPath);
  } else {
    loaded = loadClassicClient(setup.p6ClientPath, schemaPath);
  }
  const { prisma, Prisma } = loaded;

  // workaround for https://github.com/prisma/prisma/issues/18292
  prisma[Symbol.for("nodejs.util.inspect.custom")] = "PrismaClient";

  const replServer = repl.start({
    prompt: "◭ > ",
    useColors: true,
  });

  replServer.context.prisma = prisma;
  if (Prisma) replServer.context.Prisma = Prisma;

  // Inject AI functions
  const { ai, run } = createAIFunction(replServer, options.schema);
  replServer.context.ai = ai;
  replServer.context.run = run;

  replServer.on("exit", async () => {
    try {
      await prisma.$disconnect();
    } finally {
      process.exit(0);
    }
  });
}

main().catch((err) => {
  console.error(chalk.red(err?.stack || String(err)));
  process.exit(1);
});
