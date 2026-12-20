const fs = require("fs");
const path = require("path");
const chalk = require("chalk");

/**
 * Reads the Prisma schema file from the project
 * @param {string} schemaPath - Schema path from CLI option
 * @returns {string|null} - Schema content or null if not found
 */
function readPrismaSchema(schemaPath) {
  try {
    const resolvedPath = path.isAbsolute(schemaPath)
      ? schemaPath
      : path.join(process.cwd(), schemaPath);
    
    if (fs.existsSync(resolvedPath)) {
      return fs.readFileSync(resolvedPath, "utf-8");
    } else {
      console.error(`❌ Schema file not found: ${resolvedPath}`);
      return null;
    }
  } catch (error) {
    console.error("Error reading Prisma schema:", error.message);
    return null;
  }
}

/**
 * Generates a prompt for the LLM with schema context
 * @param {string} schema - Prisma schema content
 * @param {string} userQuery - User's natural language query
 * @returns {string} - Formatted prompt
 */
function generatePrompt(schema, userQuery) {
  return `You are a Prisma ORM expert. Given the following Prisma schema, generate the exact Prisma Client command to accomplish the user's request.

PRISMA SCHEMA:
\`\`\`prisma
${schema}
\`\`\`

USER REQUEST: ${userQuery}

INSTRUCTIONS:
- Return ONLY the Prisma command, no explanations
- Use the prisma client instance (already available as 'prisma')
- Format as executable JavaScript code with proper indentation
- Use multi-line formatting for better readability
- Include necessary options like 'include', 'select', 'where', etc.
- Use async/await syntax with 'await'

EXAMPLE OUTPUT FORMAT:
await prisma.user.findMany({
  where: {
    email: {
      contains: '@example.com'
    }
  }
})

Generate the command:`;
}

const DEFAULT_MODELS = {
  openrouter: "anthropic/claude-sonnet-5.5",
  openai: "gpt-6.1-terra",
  anthropic: "claude-sonnet-5-5",
};

// Generous enough for complex queries and for reasoning models,
// which spend part of the budget before emitting the answer.
const MAX_OUTPUT_TOKENS = 4096;

/**
 * Strips markdown code fences the model may wrap around the command.
 */
function cleanCommand(text) {
  const fenced = text.match(/```[\w-]*\n?([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

/**
 * Calls an LLM API to generate Prisma commands
 * @param {string} prompt - The formatted prompt
 * @returns {Promise<string>} - Generated Prisma command
 */
async function callLLM(prompt) {
  // Check for API key
  const apiKey = process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY;
  
  if (!apiKey) {
    throw new Error(
      "No API key found. Please set OPENAI_API_KEY, ANTHROPIC_API_KEY, or OPENROUTER_API_KEY environment variable."
    );
  }

  // Use OpenRouter if available
  if (process.env.OPENROUTER_API_KEY) {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "HTTP-Referer": "https://github.com/williamwa/prisma-ai-console",
        "X-Title": "Prisma AI Console",
      },
      body: JSON.stringify({
        model: process.env.OPENROUTER_MODEL || DEFAULT_MODELS.openrouter,
        messages: [{ role: "user", content: prompt }],
        max_tokens: MAX_OUTPUT_TOKENS,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenRouter API error: ${error}`);
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  }

  // Use OpenAI if available
  if (process.env.OPENAI_API_KEY) {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || DEFAULT_MODELS.openai,
        messages: [{ role: "user", content: prompt }],
        // Newer OpenAI models reject `max_tokens` and custom temperatures
        max_completion_tokens: MAX_OUTPUT_TOKENS,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenAI API error: ${error}`);
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  }

  // Use Anthropic if available
  if (process.env.ANTHROPIC_API_KEY) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || DEFAULT_MODELS.anthropic,
        max_tokens: MAX_OUTPUT_TOKENS,
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Anthropic API error: ${error}`);
    }

    const data = await response.json();
    return data.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("")
      .trim();
  }

  throw new Error("No supported LLM API key found");
}

/**
 * Main AI function that generates Prisma commands
 * @param {object} replServer - REPL server instance for accessing context
 * @param {string} schemaPath - Schema path from CLI option
 * @returns {object} - Object with ai and run functions
 */
function createAIFunction(replServer, schemaPath) {
  const schema = readPrismaSchema(schemaPath);

  if (!schema) {
    return {
      ai: function ai() {
        console.error(
          "❌ Could not find Prisma schema. Please ensure schema.prisma exists in your project."
        );
      },
      run: async function run() {
        console.error("❌ Schema not loaded");
      },
    };
  }

  const ai = async function ai(query) {
    if (!query || typeof query !== "string") {
      console.log("Usage: ai('your natural language query')");
      console.log("Example: ai('find all users with gmail addresses')");
      return;
    }

    try {
      console.log("🤖 Generating Prisma command...");
      const prompt = generatePrompt(schema, query);
      const command = await callLLM(prompt);

      console.log("\n✨ Generated command:");
      console.log(chalk.cyan(cleanCommand(command)));
      console.log("\n💡 Copy and paste to execute\n");
    } catch (error) {
      console.error("❌ Error generating command:", error.message);
    }
  };

  const run = async function run(query) {
    if (!query || typeof query !== "string") {
      console.log("Usage: run('your natural language query')");
      console.log("Example: run('find all users with gmail addresses')");
      return;
    }

    try {
      console.log("🤖 Generating and running Prisma command...");
      const prompt = generatePrompt(schema, query);
      const command = await callLLM(prompt);

      const code = cleanCommand(command);

      console.log(`\n✨ Generated: ${code}`);
      console.log("🚀 Executing...\n");

      // Execute the command using REPL eval for async support
      if (replServer && replServer.eval) {
        return new Promise((resolve, reject) => {
          replServer.eval(code, replServer.context, 'repl', (err, result) => {
            if (err) {
              console.error("❌ Error:", err.message);
              resolve(null);
            } else {
              resolve(result);
            }
          });
        });
      }
      // Fallback to direct eval (won't support await)
      return eval(code);
    } catch (error) {
      console.error("❌ Error:", error.message);
      return null;
    }
  };

  return { ai, run };
}

module.exports = { createAIFunction };
