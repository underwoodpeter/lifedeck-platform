#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import * as fs from "fs";
import * as path from "path";
import { TripdeckStack } from "../lib/tripdeck-stack";
import { LifeDeckDemoStack } from "../lib/demo-stack";
import { CompetitionDemoAccessStack } from "../lib/competition-demo-access-stack";

// Owner details and optional extras live in cdk/config.json (gitignored) --
// copy config.example.json to start -- or, for a deployment kept outside the
// checkout, in $LIFEDECK_CONFIG_DIR/cdk/config.json (tools/deploy decrypts a
// private deployment's configuration there for the length of one run).
const configDir = process.env.LIFEDECK_CONFIG_DIR;
const configPath = configDir ? path.join(path.resolve(configDir), "cdk/config.json") : path.join(__dirname, "../config.json");
if (!fs.existsSync(configPath)) throw new Error(`${configPath} not found -- copy cdk/config.example.json and fill it in`);
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

const app = new cdk.App();
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: config.region || "us-east-1" };

// ── Production stack ─────────────────────────────────────────────────────────
new TripdeckStack(app, "TripdeckStack", { env, suffix: "prod", ...config.prod, systems: config.systems, heat: config.heat, items: config.items, finance: config.finance });

// ── V2 staging stack (optional) ──────────────────────────────────────────────
if (config.v2) new TripdeckStack(app, "TripdeckStackV2", { env, suffix: "v2", ...config.v2 });

// ── Public demo (static, sample data only) ───────────────────────────────────
new LifeDeckDemoStack(app, "LifeDeckDemoStack", { env });

// ── OpenClaw Challenge demo (static, the recovered synthetic household) ──────
// A second, independent copy, isolated for a shared account: only its two buckets, a
// distribution and log delivery, all tagged. Bootstrapless (no CDK bootstrap roles or
// assets): deployed with plain CloudFormation through the roles below, never through
// the CDK execution role.
new LifeDeckDemoStack(app, "LifeDeckCompetitionDemoStack", { env, site: "competition-demo", isolated: true,
  synthesizer: new cdk.BootstraplessSynthesizer(),
  description: "LifeDeck OpenClaw Challenge demo: static site, synthetic data, browser only" });
// Its deployment roles and budget, from the private configuration:
//   "competitionDemo": { "adminRoleArn": "...", "budgetEmail": "...", "budgetLimitUsd": 5 }
if (config.competitionDemo) new CompetitionDemoAccessStack(app, "LifeDeckCompetitionDemoAccessStack", { env,
  synthesizer: new cdk.BootstraplessSynthesizer(),
  site: "competition-demo", siteStackName: "LifeDeckCompetitionDemoStack",
  adminRoleArn: config.competitionDemo.adminRoleArn, budgetEmail: config.competitionDemo.budgetEmail,
  budgetLimitUsd: Number(config.competitionDemo.budgetLimitUsd) || 5,
  description: "LifeDeck OpenClaw Challenge demo: its deployment roles (scoped to the demo only) and budget" });
