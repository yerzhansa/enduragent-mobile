import type { ConfigContext, ExpoConfig } from "expo/config";

const STORE_APP_ID = "icu.enduragent.app";
const TEST_APP_ID = "icu.enduragent.mobile";
const STORE_VARIANT = "store";

function appId(variant: unknown): string {
  if (variant === undefined || variant === "") {
    return TEST_APP_ID;
  }
  if (variant === STORE_VARIANT) {
    return STORE_APP_ID;
  }
  throw new Error(
    `APP_VARIANT is ${JSON.stringify(variant)}; leave it unset for a test build or set "store"`,
  );
}

export default function appConfig({ config }: ConfigContext): ExpoConfig {
  const id = appId(process.env["APP_VARIANT"]);
  return {
    ...config,
    name: "Enduragent",
    slug: "enduragent",
    ios: { ...config.ios, bundleIdentifier: id },
    android: { ...config.android, package: id },
  };
}
