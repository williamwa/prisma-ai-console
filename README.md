# prisma-ai-console

AI-powered REPL console for Prisma ORM with natural language query generation

## Screenshot

![Screenshot](./docs/prisma-ai-console-1.png)
![Screenshot](./docs/prisma-ai-console-2.png)

## Usage

- From your project directory, run:

```bash
npx prisma-ai-console
```

Auto-detects your Prisma version and client path. Supports both **Prisma 6** and **Prisma 7** (with either the `prisma-client` or the `prisma-client-js` generator). Requires Node.js 20.19+ (22.18+ recommended).

For **Prisma 7**, set `DATABASE_URL` (a `.env` file in the current directory is loaded automatically) and make sure `prisma generate` has been run. The driver adapter is auto-detected from your project's dependencies:

| Provider | Adapters (first installed wins) |
| --- | --- |
| PostgreSQL / CockroachDB | `@prisma/adapter-pg`, `@prisma/adapter-neon` |
| MySQL | `@prisma/adapter-mariadb`, `@prisma/adapter-planetscale` |
| SQLite | `@prisma/adapter-better-sqlite3`, `@prisma/adapter-libsql` |
| SQL Server | `@prisma/adapter-mssql` |

Inside the console, `prisma` is your client instance and `Prisma` is the generated namespace (error classes, `Prisma.sql`, etc.).

- Optional flags:
  - `--client` or `-c`: Override the Prisma client path (auto-detected if not provided)
  - `--schema` or `-s`: Set schema file location (default: `./prisma/schema.prisma`)

```bash
# Prisma 6 (auto-detected, or explicit)
npx prisma-ai-console -c ./node_modules/@prisma/client

# Prisma 7 (auto-detected from generator output in schema, or explicit)
npx prisma-ai-console -c ./generated/prisma/client
```

## AI-Powered Query Generation 🤖

Generate Prisma queries using natural language! The console now includes an `ai()` function that understands your database schema and generates the appropriate Prisma commands.

### Setup

Set your API key as an environment variable:

```bash
# For OpenAI
export OPENAI_API_KEY=your-api-key-here
export OPENAI_MODEL=gpt-6.1-terra                 # Optional, this is the default

# Or for Anthropic Claude
export ANTHROPIC_API_KEY=your-api-key-here
export ANTHROPIC_MODEL=claude-sonnet-5-5          # Optional, this is the default

# Or for OpenRouter (supports multiple models)
export OPENROUTER_API_KEY=your-api-key-here
export OPENROUTER_MODEL=anthropic/claude-sonnet-5.5  # Optional, this is the default
```

If multiple keys exist, OpenRouter will be used first, then OpenAI, then Anthropic.

### Examples

```javascript
// 1. ai(query) - Generate a Prisma command
await ai('find all users with gmail addresses')
// Displays the command, copy and paste to execute

// 2. run(query) - Generate and execute in one step
await run('get the top 10 most played songs with their artist names')
// Generates the command and runs it immediately, returns the result
```

### Example

```javascript
◭ > await ai('find all users created in the last 7 days')
🤖 Generating Prisma command...

✨ Generated command:
await prisma.user.findMany({ where: { createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } } })

💡 Copy and paste to execute, or assign to a variable
```

### Features

Two powerful commands:

- **`ai(query)`** - Generate Prisma commands from natural language
- **`run(query)`** - Generate and execute in one step

The AI automatically:

- Reads your Prisma schema
- Understands your database structure
- Generates accurate Prisma Client queries
- Supports complex queries with relations, filters, and aggregations

## Acknowledgments

This project is built on top of [prisma-console](https://github.com/Kinjalrk2k/prisma-console) by Kinjal Raykarmakar. All the original REPL console features are still available, with AI-powered query generation added on top.

Original console feature included:

![Screenshot](./docs/screenshot.png)
![Screenshot 2](./docs/screenshot2.png)
