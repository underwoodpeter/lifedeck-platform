#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import * as fs from "fs";
import * as path from "path";
import { TripdeckStack } from "../lib/tripdeck-stack";
import { LifeDeckDemoStack } from "../lib/demo-stack";
import { WebAccessStack } from "../lib/web-access-stack";
import { SiteStatsStack } from "../lib/site-stats-stack";
import { DnsVerificationStack } from "../lib/dns-verification-stack";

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

// ── The public sites (lifedeckai.org and its demo), isolated in a shared account ──
// Only from the private configuration ("web": domain, hosted zone, administrator role,
// budget), so nothing account-specific is in the code. Each site is its own bootstrapless
// stack (no CDK bootstrap roles or assets), deployed with plain CloudFormation through its
// own roles in LifeDeckWebAccessStack -- never through the CDK execution role.
//   "web": { "domain": "...", "hostedZoneId": "...", "adminRoleArn": "...", "budgetEmail": "...", "budgetLimitUsd": 5,
//            "certificateArns": { "website": "arn:aws:acm:us-east-1:...", "competition-demo": "..." },
//            "acmKmsKeyArn": "arn:aws:kms:us-east-1:...:key/..." }   // ACM's AWS-managed key (alias/aws/acm)
// The certificates are created by LifeDeckWebAccessStack (its outputs); a site's stack is
// synthesized only once its certificate's ARN is in the configuration.
if (config.web) {
  const w = config.web, zone = { hostedZoneId: w.hostedZoneId, hostedZoneName: w.domain };
  // No CDK bootstrap roles or assets, and no AWS::CDK::Metadata resource: a site's template
  // holds only a static site's resource types (deploy-site.sh and the deployer's IAM refuse others).
  const bootstrapless = new cdk.BootstraplessSynthesizer(), standalone = { env, synthesizer: bootstrapless, analyticsReporting: false };
  const sites = [
    { site: "website", stackName: "LifeDeckWebsiteStack", domainNames: [w.domain, `www.${w.domain}`], viewerFunction: true },
    { site: "competition-demo", stackName: "LifeDeckCompetitionDemoStack", domainNames: [`demo.${w.domain}`] },
  ];
  const certificateArn = (site: string) => { const a = w.certificateArns?.[site];
    if (a !== undefined && !/^arn:aws:acm:us-east-1:\d{12}:certificate\/[0-9a-f-]{36}$/.test(a)) throw new Error(`web.certificateArns.${site} is not a us-east-1 ACM certificate ARN`);
    return a; };
  const acmKmsKeyArn = w.acmKmsKeyArn;
  if (acmKmsKeyArn !== undefined && !/^arn:aws:kms:us-east-1:\d{12}:key\/[0-9a-f-]{36}$/.test(acmKmsKeyArn)) throw new Error("web.acmKmsKeyArn is not a us-east-1 KMS key ARN");
  // The website: static pages, no scripts at all.
  if (certificateArn("website")) new LifeDeckDemoStack(app, "LifeDeckWebsiteStack", { ...standalone, site: "website",
    description: "LifeDeck public website: static pages, no scripts, cookies or tracking",
    isolated: { domainNames: sites[0].domainNames, certificateArn: certificateArn("website"), ...zone, directoryIndexes: true, redirectToPrimary: true,
      contentSecurityPolicy: "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
  // The OpenClaw Challenge demo: the app on the recovered synthetic household, browser only.
  if (certificateArn("competition-demo")) new LifeDeckDemoStack(app, "LifeDeckCompetitionDemoStack", { ...standalone, site: "competition-demo",
    description: "LifeDeck OpenClaw Challenge demo: static site, synthetic data, browser only",
    isolated: { domainNames: sites[1].domainNames, certificateArn: certificateArn("competition-demo"), ...zone, spa: true,
      contentSecurityPolicy: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
  // Statistics from CloudFront's own request logs (docs/PUBLIC_SITES.md → Statistics): only when the
  // private configuration names the distributions ("siteStats": { "distributionIds": { "website": "E…",
  // "competition-demo": "E…" }, "rawRetentionDays": 3 }). Downloads are the site's own /… files in site/resources.json.
  const st = w.siteStats;
  if (st?.distributionIds) {
    const resources = JSON.parse(fs.readFileSync(path.join(__dirname, "../../site/resources.json"), "utf8"));
    const downloads = (resources.resources || [])
      .filter((r: { category?: string; url?: string }) => r.category === "downloads" && String(r.url || "").startsWith("/")).map((r: { url: string }) => r.url);
    // The website's pages, from its own build (each index.html → its directory path); the demo's one page.
    // Only these paths (and the listed downloads) are ever stored in the daily totals.
    require("child_process").execFileSync(process.execPath, [path.join(__dirname, "../../site/build.mjs")], { stdio: "ignore" });
    const dist = path.join(__dirname, "../../site/dist"), pages: string[] = [];
    (function walk(d: string) { for (const n of fs.readdirSync(d)) { const q = path.join(d, n); if (fs.statSync(q).isDirectory()) walk(q); else if (n === "index.html") pages.push(`/${path.relative(dist, path.dirname(q))}/`.replace(/\/+/g, "/")); } })(dist);
    const statsSites = [
      ...(st.distributionIds.website ? [{ site: "website", distributionId: st.distributionIds.website, pages: pages.sort(), hosts: sites[0].domainNames, downloads }] : []),
      ...(st.distributionIds["competition-demo"] ? [{ site: "competition-demo", distributionId: st.distributionIds["competition-demo"], pages: ["/", "/index.html"], hosts: sites[1].domainNames }] : []),
    ];
    new SiteStatsStack(app, "LifeDeckSiteStatsStack", { ...standalone, sites: statsSites, adminRoleArn: w.adminRoleArn, rawRetentionDays: st.rawRetentionDays,
      description: "LifeDeck public sites: statistics from CloudFront's request logs (reduced fields, raw records kept a few days, daily counts only)" });
  }
  // Search engine domain verification (one apex TXT record set), only when the private configuration names values.
  const dv = w.dnsVerification;
  if (dv?.txt?.length) new DnsVerificationStack(app, "LifeDeckDnsVerificationStack", { ...standalone, hostedZoneId: w.hostedZoneId, hostedZoneName: w.domain,
    txt: dv.txt, description: "LifeDeck public sites: search engine domain verification (one TXT record set at the apex)" });
  new WebAccessStack(app, "LifeDeckWebAccessStack", { ...standalone, sites, hostedZoneId: w.hostedZoneId, hostedZoneName: w.domain,
    adminRoleArn: w.adminRoleArn, acmKmsKeyArn, budgetEmail: w.budgetEmail, budgetLimitUsd: Number(w.budgetLimitUsd) || 5, extraBudgetSites: st?.distributionIds ? ["site-stats"] : [],
    description: "LifeDeck public sites: per-site certificates and deployment roles (each scoped to its own stack) and a budget" });
}
