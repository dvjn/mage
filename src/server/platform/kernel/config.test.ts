import { describe, expect, it } from "vite-plus/test";

import { loadConfig } from "./config.ts";

const valid = {
  DATABASE_URL: "postgres://mage:mage@localhost:5432/mage",
  BASE_URL: "http://localhost:4783",
  AUTH_SECRET: "test-secret-that-is-long-enough-1234567890",
  CREDENTIAL_KEY: Buffer.alloc(32, 7).toString("base64"),
};
const developmentSecret = "mage-development-secret-do-not-use-in-production";
const developmentKey = "bWFnZS1kZXZlbG9wbWVudC1vbmx5LWNyZWRlbnRpYWw=";

describe("loadConfig", () => {
  it("reads a valid environment", () => {
    expect(loadConfig(valid)).toMatchObject({ baseUrl: "http://localhost:4783", port: 4783 });
  });

  it("uses the stand-in model only when asked, and never in production", () => {
    expect(loadConfig(valid).fakeModels).toBe(false);
    expect(loadConfig({ ...valid, MODEL_GATEWAY: "fake" }).fakeModels).toBe(true);
    expect(() => loadConfig({ ...valid, MODEL_GATEWAY: "other" })).toThrow(/MODEL_GATEWAY/);
    expect(() => loadConfig({ ...valid, MODEL_GATEWAY: "fake", NODE_ENV: "production" })).toThrow(
      /MODEL_GATEWAY/,
    );
  });

  it("serves artifacts from an origin and port of their own, or not at all", () => {
    expect(loadConfig(valid)).toMatchObject({ artifactOrigin: null, artifactPort: null });
    expect(
      loadConfig({ ...valid, ARTIFACT_ORIGIN: "http://localhost:4784/", ARTIFACT_PORT: "4784" }),
    ).toMatchObject({ artifactOrigin: "http://localhost:4784", artifactPort: 4784 });
    expect(() => loadConfig({ ...valid, ARTIFACT_ORIGIN: valid.BASE_URL })).toThrow(
      /ARTIFACT_ORIGIN/,
    );
    expect(() => loadConfig({ ...valid, ARTIFACT_ORIGIN: "ftp://x" })).toThrow(/ARTIFACT_ORIGIN/);
    expect(() => loadConfig({ ...valid, ARTIFACT_PORT: "4783" })).toThrow(/ARTIFACT_PORT/);
    expect(loadConfig({ ...valid, ARTIFACT_PORT: "" }).artifactPort).toBeNull();
  });

  it("takes an artifact origin per artifact as a wildcard leftmost label", () => {
    const wild = (origin: string) => loadConfig({ ...valid, ARTIFACT_ORIGIN: origin });
    expect(wild("https://*.Artifacts.example").artifactOrigin).toBe("https://*.artifacts.example");
    for (const bad of ["http://a*.example.com", "http://x.*.example.com", "http://*.*.example"]) {
      expect(() => wild(bad), bad).toThrow(/ARTIFACT_ORIGIN/);
    }
    const base = new URL(valid.BASE_URL!).host;
    expect(() => wild(`http://*.${base}`)).not.toThrow();
    const apex = new URL(valid.BASE_URL!).hostname.split(".").slice(-2).join(".");
    expect(() =>
      loadConfig({
        ...valid,
        BASE_URL: `https://app.${apex}`,
        ARTIFACT_ORIGIN: `https://*.${apex}`,
      }),
    ).toThrow(/ARTIFACT_ORIGIN/);
  });

  it("lets everyone create team orgs unless only the operators may", () => {
    expect(loadConfig(valid)).toMatchObject({ teamOrgs: "everyone", operatorEmails: [] });
    expect(
      loadConfig({ ...valid, TEAM_ORGS: "operator", OPERATOR_EMAILS: " Ada@Example.com, ,b@x.io" }),
    ).toMatchObject({ teamOrgs: "operator", operatorEmails: ["ada@example.com", "b@x.io"] });
    expect(() => loadConfig({ ...valid, TEAM_ORGS: "admins" })).toThrow(/TEAM_ORGS/);
  });

  it("reads an OpenID Connect provider from all three of its variables, or none", () => {
    const oidc = {
      OIDC_ISSUER: "https://id.example.com/application/o/mage/",
      OIDC_CLIENT_ID: "mage",
      OIDC_CLIENT_SECRET: "s3cret",
    };
    expect(loadConfig(valid).oidc).toBeNull();
    expect(loadConfig({ ...valid, ...oidc }).oidc).toEqual({
      issuer: "https://id.example.com/application/o/mage/",
      clientId: "mage",
      clientSecret: "s3cret",
      name: "SSO",
    });
    expect(loadConfig({ ...valid, ...oidc, OIDC_NAME: "Authentik" }).oidc?.name).toBe("Authentik");
    expect(() => loadConfig({ ...valid, ...oidc, OIDC_CLIENT_SECRET: "" })).toThrow(/together/);
    expect(() => loadConfig({ ...valid, OIDC_CLIENT_ID: "mage" })).toThrow(/together/);
    expect(() => loadConfig({ ...valid, ...oidc, OIDC_ISSUER: "id.example.com" })).toThrow(
      /OIDC_ISSUER/,
    );
  });

  it("reads object storage from all four of its variables, or none", () => {
    const storage = {
      STORAGE_URL: "http://localhost:9000/mage/",
      STORAGE_REGION: "us-east-1",
      STORAGE_ACCESS_KEY_ID: "key",
      STORAGE_SECRET_ACCESS_KEY: "secret",
    };
    expect(loadConfig(valid).storage).toBeNull();
    expect(loadConfig({ ...valid, ...storage }).storage).toEqual({
      url: "http://localhost:9000/mage",
      region: "us-east-1",
      accessKeyId: "key",
      secretAccessKey: "secret",
    });
    expect(() => loadConfig({ ...valid, ...storage, STORAGE_REGION: "" })).toThrow(/together/);
    expect(() => loadConfig({ ...valid, STORAGE_URL: storage.STORAGE_URL })).toThrow(/together/);
    expect(() => loadConfig({ ...valid, ...storage, STORAGE_URL: "s3://mage" })).toThrow(
      /STORAGE_URL/,
    );
  });

  it("rejects a non-numeric PORT", () => {
    expect(() => loadConfig({ ...valid, PORT: "abc" })).toThrow(/PORT/);
  });

  it("defaults LOG_FORMAT to json and rejects unknown formats", () => {
    expect(loadConfig(valid).logFormat).toBe("json");
    expect(loadConfig({ ...valid, LOG_FORMAT: "pretty" }).logFormat).toBe("pretty");
    expect(() => loadConfig({ ...valid, LOG_FORMAT: "text" })).toThrow(/LOG_FORMAT/);
  });

  it("requires BASE_URL", () => {
    expect(() => loadConfig({})).toThrow(/BASE_URL/);
  });

  it("rejects a BASE_URL that is not an http(s) URL", () => {
    expect(() => loadConfig({ BASE_URL: "localhost:4783" })).toThrow(/BASE_URL/);
  });

  it("requires AUTH_SECRET", () => {
    expect(() => loadConfig({ BASE_URL: "http://localhost:4783" })).toThrow(/AUTH_SECRET/);
  });

  it("rejects an AUTH_SECRET shorter than 32 characters", () => {
    expect(() => loadConfig({ ...valid, AUTH_SECRET: "x".repeat(31) })).toThrow(/AUTH_SECRET/);
  });

  it("accepts the development AUTH_SECRET outside production only", () => {
    expect(loadConfig({ ...valid, AUTH_SECRET: developmentSecret }).authSecret).toBe(
      developmentSecret,
    );
    expect(() =>
      loadConfig({ ...valid, AUTH_SECRET: developmentSecret, NODE_ENV: "production" }),
    ).toThrow(/AUTH_SECRET/);
  });

  it("reads CREDENTIAL_KEY as 32 bytes", () => {
    expect(loadConfig(valid).credentialKey).toEqual(Buffer.alloc(32, 7));
  });

  it("requires CREDENTIAL_KEY", () => {
    expect(() => loadConfig({ ...valid, CREDENTIAL_KEY: undefined })).toThrow(/CREDENTIAL_KEY/);
  });

  it("rejects a CREDENTIAL_KEY that is not 32 bytes", () => {
    const short = Buffer.alloc(31, 7).toString("base64");
    expect(() => loadConfig({ ...valid, CREDENTIAL_KEY: short })).toThrow(/CREDENTIAL_KEY/);
  });

  it("accepts the development CREDENTIAL_KEY outside production only", () => {
    expect(() => loadConfig({ ...valid, CREDENTIAL_KEY: developmentKey })).not.toThrow();
    expect(() =>
      loadConfig({ ...valid, CREDENTIAL_KEY: developmentKey, NODE_ENV: "production" }),
    ).toThrow(/CREDENTIAL_KEY/);
  });

  it("reads AUTH_TRUSTED_ORIGINS as a list of origins", () => {
    expect(
      loadConfig({
        ...valid,
        AUTH_TRUSTED_ORIGINS: "https://a.example/path, http://b.example:8080",
      }).authTrustedOrigins,
    ).toEqual(["https://a.example", "http://b.example:8080"]);
    expect(loadConfig(valid).authTrustedOrigins).toEqual([]);
    expect(() => loadConfig({ ...valid, AUTH_TRUSTED_ORIGINS: "a.example" })).toThrow(
      /AUTH_TRUSTED_ORIGINS/,
    );
  });

  it("turns SCIM on with a token of at least 32 characters", () => {
    expect(loadConfig(valid).scimToken).toBeNull();
    const token = "a".repeat(32);
    expect(loadConfig({ ...valid, SCIM_TOKEN: token }).scimToken).toBe(token);
    expect(() => loadConfig({ ...valid, SCIM_TOKEN: "short" })).toThrow(/SCIM_TOKEN/);
    expect(() => loadConfig({ ...valid, SCIM_TOKEN: `${token} b` })).toThrow(/SCIM_TOKEN/);
  });

  it("rejects auth library variables that would bypass this config", () => {
    expect(() =>
      loadConfig({ ...valid, BETTER_AUTH_TRUSTED_ORIGINS: "https://evil.example" }),
    ).toThrow(/BETTER_AUTH_TRUSTED_ORIGINS/);
  });

  it("traces only with an OTLP endpoint, recording content only when asked", () => {
    expect(loadConfig(valid).tracing).toBeNull();
    expect(
      loadConfig({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318/" }).tracing,
    ).toEqual({
      serviceName: "mage",
      tracesUrl: "http://jaeger:4318/v1/traces",
      headers: {},
      content: false,
    });
    expect(
      loadConfig({
        ...valid,
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318",
        OTEL_EXPORTER_OTLP_HEADERS: "x-key=a%3Db,other=c",
        TRACE_CONTENT: "true",
      }).tracing,
    ).toMatchObject({ headers: { "x-key": "a=b", other: "c" }, content: true });
    expect(() => loadConfig({ ...valid, TRACE_CONTENT: "yes" })).toThrow(/TRACE_CONTENT/);
  });
});
