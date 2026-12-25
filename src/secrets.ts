// The secret patterns, written here with no extra tool: the scan of the public CLI tree and the `pre-commit` hook use
// them. The scan is not complete, and the hooks say so.
export const PUBLIC_TREE_SECRETS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "chave privada PEM", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/ },
  { name: "token do GitHub", pattern: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{22,}\b/ }, // prettier-ignore
  { name: "token do npm", pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: "chave da AWS", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { name: "JWT", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: "token do CLI", pattern: /\brtt1\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/ },
  // the project's own providers
  { name: "chave do Paddle", pattern: /\bpdl_(?:live|sdbx)_apikey_[A-Za-z0-9_]{20,}/ }, // prettier-ignore
  { name: "chave do Neon", pattern: /\bnapi_[A-Za-z0-9]{40,}/ }, // prettier-ignore
  { name: "token da Cloudflare", pattern: /\bCLOUDFLARE_API_(?:TOKEN|KEY)["']?\s*[:=]\s*["']?[A-Za-z0-9_-]{37,}/ }, // prettier-ignore
  { name: "chave do e-mail (SES)", pattern: /\b(?:AWS_SECRET_ACCESS_KEY|aws_secret_access_key)["']?\s*[:=]\s*["']?[A-Za-z0-9/+]{40}/ }, // prettier-ignore
];

/** The keys common in a client project, which the `pre-commit` hook adds to the public tree's list. */
export const CLIENT_SECRETS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "chave do Stripe", pattern: /\b[rs]k_live_[A-Za-z0-9]{20,}/ },
  { name: "chave da Anthropic", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "chave da OpenAI", pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/ },
  { name: "token do Slack", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: "chave do Google", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

/** Every pattern the `pre-commit` hook refuses. */
export const COMMIT_SECRETS = [...PUBLIC_TREE_SECRETS, ...CLIENT_SECRETS];
