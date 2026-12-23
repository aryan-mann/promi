export declare const AppRoute: Readonly<{
  Chat: "/";
  Onboarding: "/onboard";
  Automations: "/automations";
  Settings: "/settings";
  Project: "/projects/$projectId";
  Debug: "/debug";
}>;

export declare function isAppPagePath(pathname: string): boolean;
