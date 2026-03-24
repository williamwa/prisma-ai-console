#!/usr/bin/env node
const repl = require("pretty-repl");
const path = require("path");
const fs = require("fs");
const chalk = require("chalk");
const { options } = require("./setupCLI");
const { createAIFunction } = require("./aiHelper");

/**
 * Parses the Prisma schema to find the generator output path.
 * @param {string} schemaPath - Resolved absolute path to schema file
 * @returns {string|null} - Resolved output path or null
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
 * Resolves the Prisma client path, supporting both Prisma 6 and Prisma 7.
 *
 * Prisma 6: client is generated in node_modules/@prisma/client
 * Prisma 7: client is generated to a custom output path (e.g. ./generated/prisma)
 *           and PrismaClient is imported from <output>/client
 */
function resolveClientPath(clientOption, schemaPath) {
  // User provided an explicit path
  if (clientOption) {
    return path.isAbsolute(clientOption)
      ? clientOption
      : path.join(process.cwd(), clientOption);
  }

  const resolvedSchemaPath = path.isAbsolute(schemaPath)
    ? schemaPath
    : path.join(process.cwd(), schemaPath);

  // Try Prisma 7: parse schema for generator output
  const generatorOutput = getGeneratorOutputFromSchema(resolvedSchemaPath);
  if (generatorOutput) {
    // Prisma 7 exports PrismaClient from <output>/client
    const p7ClientPath = path.join(generatorOutput, "client");
    if (fs.existsSync(generatorOutput)) {
      console.log(chalk.green(`Detected Prisma 7 client at: ${p7ClientPath}`));
      return p7ClientPath;
    }
  }

  // Try Prisma 6 default
  const p6Path = path.join(process.cwd(), "node_modules/@prisma/client");
  if (fs.existsSync(p6Path)) {
    return p6Path;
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
      const clientSubpath = path.join(fullPath, "client");
      console.log(chalk.green(`Detected Prisma 7 client at: ${clientSubpath}`));
      return clientSubpath;
    }
  }

  // Fallback — let require() produce a clear error
  console.log(
    chalk.yellow(
      "Could not auto-detect Prisma client. Use --client to specify the path.\n" +
      "  Prisma 6: npx prisma-ai-console --client ./node_modules/@prisma/client\n" +
      "  Prisma 7: npx prisma-ai-console --client ./generated/prisma/client"
    )
  );
  return p6Path;
}

const clientPath = resolveClientPath(options?.client, options?.schema);

const { PrismaClient } = require(clientPath);

const prisma = new PrismaClient();

// workaround for https://github.com/prisma/prisma/issues/18292
prisma[Symbol.for('nodejs.util.inspect.custom')] = 'PrismaClient';

const replServer = repl.start({
  prompt: "◭ > ",
  useColors: true,
});

replServer.context.prisma = prisma;

// Inject AI functions
const { ai, run } = createAIFunction(replServer, options?.schema);
replServer.context.ai = ai;
replServer.context.run = run;
