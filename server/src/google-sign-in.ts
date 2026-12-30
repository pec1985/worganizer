export type FirebaseWebConfig = { apiKey: string; projectId: string; authDomain: string };

export function googleSignInPage(config: FirebaseWebConfig, consent?: { assistant: string; requestId: string }) {
  const options = JSON.stringify({ config, consent }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Worganizer sign-in</title>
<style>
  body { font: 1rem/1.5 system-ui; margin: 12vh auto; padding: 0 1.5rem; max-width: 28rem; color: #172338; }
  button { font: inherit; padding: .65rem 1rem; border: 0; border-radius: .6rem; cursor: pointer; }
  #login, #allow { background: #1857bb; color: white; }
  button:disabled { opacity: .6; }
</style>
<h1>Worganizer</h1>
<p id="description"></p>
<button id="login">Sign in with Google</button>
<button id="allow" hidden>Allow access</button>
<button id="cancel" hidden>Cancel</button>
<p id="status" role="status"></p>
<script type="module">
  import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
  import { initializeAuth, inMemoryPersistence, browserPopupRedirectResolver, GoogleAuthProvider, signInWithPopup }
    from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
  const { config, consent } = ${options};
  const auth = initializeAuth(initializeApp(config), {
    persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver
  });
  const login = document.querySelector("#login");
  const allow = document.querySelector("#allow");
  const cancel = document.querySelector("#cancel");
  const status = document.querySelector("#status");
  if (consent) {
    document.querySelector("#description").textContent =
      "Allow " + consent.assistant + " to read, edit and delete your tasks and lists, including private lists, and change family settings?";
    cancel.hidden = false;
  }
  async function submit(data) {
    const response = await fetch(location.pathname, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data), redirect: "error"
    });
    if (consent && response.ok) {
      location.replace((await response.json()).redirect);
    } else {
      status.textContent = await response.text();
      login.disabled = response.ok;
      allow.disabled = false;
      cancel.disabled = false;
    }
  }
  cancel.onclick = () => submit({ requestId: consent.requestId, deny: true });
  login.onclick = async () => {
    login.disabled = true;
    try {
      const { user } = await signInWithPopup(auth, new GoogleAuthProvider());
      if (!consent) return await submit({ refreshToken: user.refreshToken });
      status.textContent = "Signed in as " + user.email;
      login.hidden = true;
      allow.hidden = false;
      allow.onclick = async () => {
        allow.disabled = true;
        try {
          await submit({ requestId: consent.requestId, idToken: await user.getIdToken() });
        } catch {
          status.textContent = "Could not connect. Try again.";
          allow.disabled = false;
        }
      };
    } catch (error) {
      status.textContent = error.code || "Sign-in failed.";
      login.disabled = false;
    }
  };
</script>
</html>`;
}
