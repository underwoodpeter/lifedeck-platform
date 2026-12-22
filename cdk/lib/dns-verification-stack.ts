import * as cdk     from "aws-cdk-lib";
import { Construct } from "constructs";
import * as route53 from "aws-cdk-lib/aws-route53";

// ── Domain ownership verification for search engines (Google Search Console, Bing) ──────────────
// One TXT record set at the domain's apex, holding the verification values the owner names in the
// private configuration ("web.dnsVerification.txt": ["google-site-verification=…"]). Nothing else: no
// other record, no IAM, no change to the site stacks (whose deployer roles may change only their own
// A/AAAA records). Deployed by the administrator from a reviewed change set (tools/deploy-dns-verification.sh);
// removing it is deleting this stack. The values are public in DNS by nature; they identify the
// verification, not the owner, and grant nothing.
export const VERIFICATION_VALUE = /^(google-site-verification=[A-Za-z0-9_-]{20,100}|MS=ms[0-9]{6,12})$/;

export interface DnsVerificationProps extends cdk.StackProps {
  hostedZoneId: string; hostedZoneName: string; txt: string[];
}

export class DnsVerificationStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: DnsVerificationProps) {
    super(scope, id, props);
    if (!props.txt.length || props.txt.length > 5) throw new Error("dnsVerification.txt: one to five values");
    for (const v of props.txt) if (!VERIFICATION_VALUE.test(v)) throw new Error(`dnsVerification.txt: not a recognised verification value: ${v.slice(0, 30)}…`);
    if (new Set(props.txt).size !== props.txt.length) throw new Error("dnsVerification.txt: duplicate value");
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", { hostedZoneId: props.hostedZoneId, zoneName: props.hostedZoneName });
    new route53.TxtRecord(this, "Verification", { zone, values: props.txt, ttl: cdk.Duration.minutes(5),
      comment: "Search engine domain verification (LifeDeck public sites)" });
    cdk.Tags.of(this).add("lifedeck:site", "dns-verification");
  }
}
