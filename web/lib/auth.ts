/**
 * Google Sign-In wrapper + JWT token management.
 *
 * Uses Google Identity Services (GSI) for authentication,
 * stores JWT and user info in localStorage.
 */

import type { UserInfo } from "./api";

const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "";
const TOKEN_KEY = "prabhupada_token";
const USER_KEY = "prabhupada_user";
const API_BASE = "/api";

export type { UserInfo };

interface AuthResult {
  token: string;
  user: UserInfo;
}

const pendingGsiButtons: Array<{
  buttonElementId: string;
  onSuccess: (user: UserInfo) => void;
}> = [];
let gsiCallbackInitialized = false;
let latestOnSuccess: ((user: UserInfo) => void) | null = null;

/**
 * Initialize Google Sign-In and render the button.
 * Queues multiple buttons safely if the GSI script is still loading.
 */
export function initGoogleSignIn(
  buttonElementId: string,
  onSuccess: (user: UserInfo) => void
): void {
  if (typeof window === "undefined") return;

  const google = (window as any).google;
  if (google?.accounts?.id) {
    renderGSIButton(buttonElementId, onSuccess);
    return;
  }

  pendingGsiButtons.push({ buttonElementId, onSuccess });

  const existingScript = document.getElementById("google-gsi-script");
  if (existingScript) {
    return; // onload will flush pendingGsiButtons
  }

  const script = document.createElement("script");
  script.id = "google-gsi-script";
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.defer = true;
  script.onload = () => {
    while (pendingGsiButtons.length > 0) {
      const next = pendingGsiButtons.shift()!;
      renderGSIButton(next.buttonElementId, next.onSuccess);
    }
  };
  document.head.appendChild(script);
}

function renderGSIButton(
  buttonElementId: string,
  onSuccess: (user: UserInfo) => void
): void {
  const google = (window as any).google;
  if (!google?.accounts?.id) return;

  latestOnSuccess = onSuccess;

  if (!gsiCallbackInitialized) {
    gsiCallbackInitialized = true;
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      use_fedcm_for_prompt: true,
      callback: async (response: { credential: string }) => {
        try {
          const result = await loginWithGoogle(response.credential);
          latestOnSuccess?.(result.user);
        } catch {
          const el = document.getElementById(buttonElementId);
          const container = el?.parentElement;
          if (container && !container.querySelector(".auth-error")) {
            const msg = document.createElement("p");
            msg.className = "auth-error";
            msg.style.cssText = "color:#B84422;font-size:14px;margin-top:8px;text-align:center;";
            msg.textContent = "Sign-in failed. Please try again.";
            container.appendChild(msg);
            setTimeout(() => msg.remove(), 5000);
          }
        }
      },
    });
  }

  const buttonEl = document.getElementById(buttonElementId);
  if (buttonEl) {
    google.accounts.id.renderButton(buttonEl, {
      theme: "filled_black",
      size: "large",
      shape: "pill",
      text: "signin_with",
      width: 280,
    });
  }
}

/**
 * Exchange Google ID token for app JWT via backend.
 */
export async function loginWithGoogle(idToken: string): Promise<AuthResult> {
  const res = await fetch(`${API_BASE}/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id_token: idToken }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || "Authentication failed");
  }

  const data: AuthResult = await res.json();

  // Persist to localStorage
  localStorage.setItem(TOKEN_KEY, data.token);
  localStorage.setItem(USER_KEY, JSON.stringify(data.user));

  return data;
}

/**
 * Get stored JWT token.
 */
export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

/**
 * Get stored user info.
 */
export function getUser(): UserInfo | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UserInfo;
  } catch {
    return null;
  }
}

/**
 * Update stored user info (e.g., after quota refresh).
 */
export function setUser(user: UserInfo): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

/**
 * Check if user is logged in (token exists and not expired).
 */
export function isLoggedIn(): boolean {
  const token = getToken();
  if (!token) return false;

  try {
    // Decode JWT payload (base64url) to check expiry
    const payload = JSON.parse(atob(token.split(".")[1]));
    const now = Math.floor(Date.now() / 1000);
    return payload.exp > now;
  } catch {
    return false;
  }
}

/**
 * Log out — clear localStorage and redirect to auth page.
 */
export function logout(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  // Replace (not push) so back button doesn't return to authed page
  window.location.replace("/auth/");
}
