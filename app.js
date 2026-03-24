#!/usr/bin/env node
const repl = require("pretty-repl");
const path = require("path");
const fs = require("fs");
const chalk = require("chalk");

// Load .env from cwd if it exists
const envPath = path.join(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    // Strip surrounding quotes
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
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
 * Loads PrismaClient for Prisma 6 (classic require from node_modules).
 */
function loadPrisma6(clientPath) {
  const { PrismaClient } = require(clientPath);
  return new PrismaClient();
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
 * Adapter package names by database provider, in priority order.
 */
const ADAPTER_MAP = {
  postgresql: [
    "@prisma/adapter-pg",
    "@prisma/adapter-neon",
    "@prisma/adapter-pg-lite",
  ],
  cockroachdb: ["@prisma/adapter-pg"],
  mysql: ["@prisma/adapter-mysql2", "@prisma/adapter-planetscale"],
  sqlite: ["@prisma/adapter-better-sqlite3", "@prisma/adapter-libsql"],
};

/**
 * Finds and loads the appropriate driver adapter for Prisma 7.
 */
function loadAdapter(provider, projectDir) {
  const candidates = ADAPTER_MAP[provider] || ADAPTER_MAP["postgresql"];

  for (const pkg of candidates) {
    try {
      const adapterPath = path.join(projectDir, "node_modules", pkg);
      const mod = require(adapterPath);
      // Each adapter exports a class like PrismaPg, PrismaMySQL2, PrismaBetterSqlite3, etc.
      const adapterClass = Object.values(mod).find(
        (v) => typeof v === "function" && v.name && v.name.startsWith("Prisma")
      );
      if (adapterClass) {
        console.log(chalk.green(`Using adapter: ${pkg}`));
        return { adapterClass, pkg };
      }
    } catch (_) {}
  }

  console.log(
    chalk.red(
      `No compatible driver adapter found for provider "${provider}".\n` +
      `Please install one: npm install ${(candidates[0] || "@prisma/adapter-pg")}`
    )
  );
  process.exit(1);
}

/**
 * Creates an adapter instance with the DATABASE_URL.
 */
function createAdapterInstance(adapterClass, pkg, provider) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.log(
      chalk.red("DATABASE_URL environment variable is required for Prisma 7.")
    );
    process.exit(1);
  }

  if (pkg.includes("sqlite") || pkg.includes("libsql")) {
    return new adapterClass({ url: connectionString });
  }
  return new adapterClass({ connectionString });
}

/**
 * Loads PrismaClient for Prisma 7 by extracting config from generated class.ts
 * and using the @prisma/client runtime directly.
 */
function loadPrisma7(generatedDir) {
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

  // 6. Find and create the adapter
  const { adapterClass, pkg } = loadAdapter(provider, projectDir);
  const adapter = createAdapterInstance(adapterClass, pkg, provider);

  console.log(chalk.green("Prisma 7 client loaded successfully"));
  return new PrismaClient({ adapter });
}

// --- Main ---

const setup = detectPrismaSetup(options?.client, options?.schema);
let prisma;

if (setup.version === 7) {
  console.log(
    chalk.cyan(`Detected Prisma 7 at: ${setup.generatedDir}`)
  );
  prisma = loadPrisma7(setup.generatedDir);
} else {
  prisma = loadPrisma6(setup.p6ClientPath);
}

// workaround for https://github.com/prisma/prisma/issues/18292
prisma[Symbol.for("nodejs.util.inspect.custom")] = "PrismaClient";

const replServer = repl.start({
  prompt: "◭ > ",
  useColors: true,
});

replServer.context.prisma = prisma;

// Inject AI functions
const { ai, run } = createAIFunction(replServer, options?.schema);
replServer.context.ai = ai;
replServer.context.run = run;
