"use client";

import { createAuthClient } from "better-auth/react";
import { twoFactorClient, usernameClient } from "better-auth/client/plugins";

/** Browser-side Better Auth client (same origin, /api/auth). */
export const authClient = createAuthClient({
  plugins: [usernameClient(), twoFactorClient()],
});

export const { signOut } = authClient;

/** Starts Microsoft Entra ID sign-in (redirects the browser). */
export function signInWithMicrosoft(callbackURL = "/") {
  return authClient.signIn.social({ provider: "entra", callbackURL, errorCallbackURL: "/sign-in" });
}
