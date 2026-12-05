#!/usr/bin/env node

/**
 * Austech AI - Environment Pre-Check Script
 * Verifies the presence and format of required environment variables before launch.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

// Simple zero-dependency .env parser
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, "utf-8");
  const result = {};
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx !== -1) {
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      result[key] = val;
    }
  }
  return result;
}

// Merge loaded env files into a lookup
const envLocal = loadEnvFile(path.join(rootDir, ".env.local"));
const envDev = loadEnvFile(path.join(rootDir, ".env.development"));
const envBase = loadEnvFile(path.join(rootDir, ".env"));

const envValues = {
  ...envBase,
  ...envDev,
  ...envLocal,
  ...process.env,
};

// Aliasing: If VITE_SUPABASE_PUBLISHABLE_KEY is present but VITE_SUPABASE_ANON_KEY is not, or vice versa
if (!envValues.VITE_SUPABASE_ANON_KEY && envValues.VITE_SUPABASE_PUBLISHABLE_KEY) {
  envValues.VITE_SUPABASE_ANON_KEY = envValues.VITE_SUPABASE_PUBLISHABLE_KEY;
}
if (!envValues.VITE_SUPABASE_PUBLISHABLE_KEY && envValues.VITE_SUPABASE_ANON_KEY) {
  envValues.VITE_SUPABASE_PUBLISHABLE_KEY = envValues.VITE_SUPABASE_ANON_KEY;
}

// Required variables to check
const REQUIRED_VARS = [
  {
    key: "VITE_SUPABASE_URL",
    description: "Supabase Project URL (e.g., https://xyzcompany.supabase.co)",
    fallback: "https://placeholder-project.supabase.co",
  },
  {
    key: "VITE_SUPABASE_ANON_KEY",
    description: "Supabase Public Anonymous Key",
    fallback: "placeholder-anon-key",
  },
];

const OPTIONAL_VARS = [
  {
    key: "VITE_APP_URL",
    description: "Application Canonical Origin",
  },
  {
    key: "VITE_SUPABASE_PROJECT_ID",
    description: "Supabase Project ID",
  },
  {
    key: "WEB_SEARCH_WORKER_URL",
    description: "Cloudflare Worker Live Web Search & Reader URL",
  },
  {
    key: "WEB_SEARCH_WORKER_API_KEY",
    description: "Cloudflare Worker Bearer API Key",
  },
];

const isStrict = process.argv.includes("--strict") || process.env.STRICT_ENV === "true";

console.log("\n=======================================================");
console.log(" 🔍 Austech AI — Environment Pre-Launch Verification");
console.log("=======================================================");

let hasMissingRequired = false;
let createdEnvFile = false;

// If .env doesn't exist, create a starter file from .env.example or sensible defaults
const dotEnvPath = path.join(rootDir, ".env");
if (!fs.existsSync(dotEnvPath)) {
  const examplePath = path.join(rootDir, ".env.example");
  let template = "";
  if (fs.existsSync(examplePath)) {
    template = fs.readFileSync(examplePath, "utf-8");
  } else {
    template = `# Austech AI Environment Variables\nVITE_SUPABASE_URL=https://placeholder-project.supabase.co\nVITE_SUPABASE_ANON_KEY=placeholder-anon-key\nVITE_SUPABASE_PUBLISHABLE_KEY=placeholder-anon-key\n`;
  }
  fs.writeFileSync(dotEnvPath, template, "utf-8");
  createdEnvFile = true;
  console.log(" [i] Notice: Created '.env' file from project template.");
}

console.log("\nChecking required environment variables:");
for (const item of REQUIRED_VARS) {
  const rawVal = envValues[item.key];
  const val = typeof rawVal === "string" ? rawVal.trim() : rawVal != null ? String(rawVal).trim() : "";
  const isSet = Boolean(val.length > 0);
  const isPlaceholder = !isSet || val.includes("placeholder");

  if (isSet && !isPlaceholder) {
    const masked = val.length > 12 ? `${val.slice(0, 6)}...${val.slice(-4)}` : "***";
    console.log(`  ✓ ${item.key.padEnd(26)} [CONFIGURED] (${masked})`);
  } else if (isPlaceholder) {
    console.log(`  ⚠ ${item.key.padEnd(26)} [USING FALLBACK] (${item.description})`);
    hasMissingRequired = true;
  } else {
    console.log(`  ✗ ${item.key.padEnd(26)} [MISSING] (${item.description})`);
    hasMissingRequired = true;
  }
}

console.log("\nChecking optional environment variables:");
for (const item of OPTIONAL_VARS) {
  const rawVal = envValues[item.key];
  const val = typeof rawVal === "string" ? rawVal.trim() : rawVal != null ? String(rawVal).trim() : "";
  if (val.length > 0) {
    let displayVal = "";
    if (item.key === "VITE_APP_URL") {
      try {
        const parsed = new URL(val);
        displayVal = ` (${parsed.origin})`;
      } catch {
        displayVal = ` (${val.length > 20 ? val.slice(0, 20) + "..." : val})`;
      }
    } else {
      displayVal = val.length > 12 ? ` (${val.slice(0, 6)}...${val.slice(-4)})` : "";
    }
    console.log(`  ✓ ${item.key.padEnd(26)} [CONFIGURED]${displayVal}`);
  } else {
    console.log(`  - ${item.key.padEnd(26)} [NOT SET] (Optional: ${item.description})`);
  }
}

console.log("-------------------------------------------------------");

if (hasMissingRequired) {
  if (isStrict) {
    console.error(" ❌ Error: Missing required environment variables in strict mode.");
    console.error("    Please supply VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
    console.log("=======================================================\n");
    process.exit(1);
  } else {
    console.log(" ℹ Status: Required variables are unconfigured or using safe fallbacks.");
    console.log("   The development server will boot with mock/brokered storage.");
    console.log("   To connect live Supabase, update your '.env' or Vercel dashboard.");
  }
} else {
  console.log(" ✅ Environment pre-check passed successfully.");
}

console.log("=======================================================\n");
process.exit(0);
