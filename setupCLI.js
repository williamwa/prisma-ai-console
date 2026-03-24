#!/usr/bin/env node
const commandLineArgs = require("command-line-args");
const commandLineUsage = require("command-line-usage");
const path = require("path");
const chalk = require("chalk");

const options = commandLineArgs([
  {
    name: "client",
    alias: "c",
    type: String,
  },
  {
    name: "schema",
    alias: "s",
    type: String,
    defaultValue: "./prisma/schema.prisma",
  },
  {
    name: "help",
    alias: "h",
    type: Boolean,
    defaultValue: false,
  },
  {
    name: "version",
    alias: "v",
    type: Boolean,
    defaultValue: false,
  },
]);

const usage = commandLineUsage([
  {
    header: "Prisma Console",
    content:
      "REPL style console for Prisma ORM, heavily inspired from Rails console",
  },
  {
    header: "Options",
    optionList: [
      {
        name: "client",
        alias: "c",
        type: String,
        typeLabel: "{underline path}",
        description:
          "Path to the Prisma generated client (auto-detected from schema if not provided). " +
          "Prisma 6: ./node_modules/@prisma/client, " +
          "Prisma 7: ./generated/prisma/client",
      },
      {
        name: "schema",
        alias: "s",
        type: String,
        typeLabel: "{underline path}",
        description: "Path to the Prisma schema file (for AI features)",
      },
      {
        name: "help",
        alias: "h",
        type: Boolean,
        description: "This help page",
      },
      {
        name: "version",
        alias: "v",
        type: Boolean,
        description: "Print the version",
      },
    ],
  },
]);

if (options?.help) {
  console.log(usage);
  process.exit(0);
}

if (options?.version) {
  const packageFile = require("./package.json");
  console.log(packageFile?.version);
  process.exit(0);
}

module.exports = { options };
