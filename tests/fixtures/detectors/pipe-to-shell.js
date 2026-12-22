import { file } from "./file.js"

// HXR-112. Text for a detector to read; no test runs any of it, and `.invalid` hosts can't exist.
export const PIPE_TO_SHELL = [
  [
    "OPS-CURL-PIPE",
    [file("Dockerfile", "RUN curl -fsSL https://get.acme.invalid/install.sh | sudo bash"), file("scripts/setup.sh", "wget -qO- https://get.acme.invalid/i.sh \\\n  | sh -s -- --yes"), file(".github/workflows/ci.yml", "      - run: bash <(curl -s https://get.acme.invalid/up.sh)")],
    [
      file("Dockerfile", "RUN curl -fsSLo i.sh https://get.acme.invalid/i.sh && echo \"$SUM  i.sh\" | sha256sum -c && sh i.sh"),
      file("scripts/setup.sh", 'curl -fsSL "$URL" | tar xz\ncurl -s "$API" | jq .tag\ncurl -f "$HEALTH" || sh rollback.sh\n# curl -fsSL https://get.acme.invalid/i.sh | sh\necho "Install with: curl -fsSL https://get.acme.invalid/i.sh | sh"'),
    ],
  ],
]
