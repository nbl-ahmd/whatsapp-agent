"use client";

/**
 * Session context.
 *
 * The session lives in one place: the browser store in `@/lib/session`, which is
 * read through `useSyncExternalStore` so the provider never copies it into
 * component state. A stored token is verified against `GET /api/auth/me` once
 * per token, and the verdict is keyed by that token so a new sign-in never
 * inherits the previous answer. Only the server can end a session: when it cannot
 * be reached (a deploy, a lost connection) the check is repeated instead. Pages read the user from here; no page reads
 * storage directly.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { api, isTemporary } from "@/lib/api";
import { keepPush, turnOffPush } from "@/lib/push";
import { clearSession, readSession, subscribeSession, writeSession } from "@/lib/session";

const AuthContext = createContext(null);
const RETRY_MS = 4_000;

// During server render and hydration there is no stored session to read, so the
// desk renders its "opening" state until the client takes over.
const getServerSession = () => undefined;

export function AuthProvider({ children }) {
  const session = useSyncExternalStore(subscribeSession, readSession, getServerSession);
  const [verification, setVerification] = useState({ token: null, state: "idle" });
  const token = session?.token ?? null;

  useEffect(() => {
    if (!token) return undefined;

    let active = true;
    let timer = null;

    const check = () =>
      api
        .get("/api/auth/me")
        .then((data) => {
          if (!active) return;
          writeSession({ token, user: data.user, organization: data.organization });
          setVerification({ token, state: "ok" });
        })
        .catch((caught) => {
          if (!active) return;
          if (isTemporary(caught)) {
            // A page already open stays open; only a first check has to wait.
            setVerification((current) =>
              current.token === token && current.state === "ok" ? current : { token, state: "unreachable" },
            );
            timer = setTimeout(check, RETRY_MS);
            return;
          }
          clearSession();
          setVerification({ token, state: "failed" });
        });
    check();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token]);

  const verified =
    token && [verification.token, verification.previous].includes(token) ? verification.state : "pending";
  const status =
    session === undefined
      ? "loading"
      : !token
        ? "signed-out"
        : verified === "ok"
          ? "signed-in"
          : verified === "failed"
            ? "signed-out"
            : verified === "unreachable"
              ? "unreachable"
              : "loading";

  const signIn = useCallback(async (email, password) => {
    const result = await api.post("/api/auth/login", { email, password }, { auth: false });
    writeSession({ token: result.token, user: result.user, organization: result.organization });
    setVerification({ token: result.token, state: "ok" });
    return result;
  }, []);

  const register = useCallback(async ({ organizationName, name, email, password, wantsManaged, wantsAi }) => {
    const result = await api.post(
      "/api/auth/register",
      { organizationName, name, email, password, wantsManaged, wantsAi },
      { auth: false },
    );
    writeSession({ token: result.token, user: result.user, organization: result.organization });
    setVerification({ token: result.token, state: "ok" });
    return result;
  }, []);

  const signOut = useCallback(() => {
    turnOffPush().catch(() => {});
    clearSession();
    setVerification({ token: null, state: "left" });
  }, []);

  const changePassword = useCallback(async (currentPassword, newPassword) => {
    const { token: next } = await api.post("/api/auth/password", { currentPassword, newPassword });
    // The old token no longer works, here or on any other device. Both tokens
    // count as checked during the swap, so the open page is not torn down.
    const session = readSession();
    flushSync(() => setVerification({ token: next, previous: session.token, state: "ok" }));
    writeSession({ ...session, token: next });
    keepPush(session.user?.id);
  }, []);

  const value = useMemo(
    () => ({
      status,
      choseSignOut: !token && verification.state === "left",
      user: session?.user ?? null,
      organization: session?.organization ?? null,
      isAdmin: ["OWNER", "ADMIN"].includes(session?.user?.role),
      signIn,
      register,
      signOut,
      changePassword,
    }),
    [status, token, verification.state, session, signIn, register, signOut, changePassword],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
