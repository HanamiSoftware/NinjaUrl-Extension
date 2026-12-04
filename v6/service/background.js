/* global chrome */
// @ts-nocheck

importScripts("../libs/NinjaAuth-iife.global.js");

console.log("Background worker attivato");

const CLIENT_ID = "bc418ed1dc646a32";
const AUTH_ENVIRONMENT = "production";
const API_BASE = "https://api.ninjaurl.io/v1";

let currentUrl = "";
let isAuthenticating = false;
let ninjaAuthInitialized = false;

//======================
// NinjaAuth Initialization
//======================

const auth = new NinjaAuth();
auth.init({
			clientId: CLIENT_ID,
			redirectUri: chrome.identity.getRedirectURL("auth"),
			platform: "extension",
			environment: AUTH_ENVIRONMENT
		});
		ninjaAuthInitialized = true;
// ======================
// INIT
// ======================
initializeAuth();

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
	if (tab.active && changeInfo.url && !isAuthenticating) {
		updateUrl(changeInfo.url);
	}
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
	const tab = await chrome.tabs.get(activeInfo.tabId);
	if (!isAuthenticating) {

		updateUrl(tab.url);
	} else {

		return;
	}

});


chrome.sidePanel.setPanelBehavior({

	openPanelOnActionClick: true
});


function updateUrl(url) {

	currentUrl = normalize(url);

	chrome.runtime.sendMessage({
		type: "URL_UPDATED",
		url: currentUrl
	}).catch(() => { });
}

function normalize(url) {
	if (
		typeof url !== "string" ||
		(!url.startsWith("https://") && !url.startsWith("http://"))
	) {
		return "This Page cannot be Shortened";
	}

	return url;
}

// ======================
// MESSAGE ROUTER
// ======================
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

	if (msg.type === "SHORTEN_URL") {
		handleShorten(msg.payload.url).then(sendResponse);
		return true;
	}

	if (msg.type === "GET_LINKS") {
		getLinks().then(sendResponse);
		return true;
	}

	if (msg.type === "GET_CURRENT_URL") {
		chrome.tabs.query({
			active: true,
			currentWindow: true
		}).then(([tab]) => {

			const url = normalize(tab?.url);

			currentUrl = url;

			sendResponse({
				url,
				tabId: tab?.id ?? null
			});

		});

		return true;
	}

	if (msg.type === "GET_USER") {
		getUser().then(sendResponse);
		return true;
	}

	if (msg.type === "RESTORE_SESSION") {
		restoreSession()
			.then((session) => {
				sendResponse({
					success: true,
					authenticated: session.authenticated,
					user: session.user,
					session: session.session,
					data: session
				});
			})
			.catch((err) => {
				sendResponse({
					success: false,
					authenticated: null,
					user: null,
					error: {
						code: err.code || "SESSION_ERROR",
						message: err.message
					}
				});
			});

		return true;
	}

	if (msg.type === "DELETE_LINK") {
		deleteLink(msg.payload.id).then(sendResponse);
		return true;
	}

	if (msg.type === "GET_LINKS_NUMBER") {
		countLinks().then(sendResponse);
		return true;
	}

	if (msg.type === "LOGIN") {
		login()
			.then((session) => {
				sendResponse({ success: true, data: session });
			})
			.catch((err) => {
				console.error("LOGIN error:", err);
				sendResponse({
					success: false,
					error: { code: err.code || "LOGIN_ERROR", message: err.message }
				});
			});
		return true;
	}

	if (msg.type === "LOGOUT") {
		logout()
			.then((session) => {
				sendResponse({ success: true, data: session });
			})
			.catch((err) => {
				sendResponse({
					success: false,
					error: { code: err.code || "LOGOUT_ERROR", message: err.message }
				});
			});
		return true;
	}


});

// ======================
// LINKS & USER MANAGEMENT
// ======================
async function getUser() {
	const res = await chrome.storage.local.get("user");
	return res.user || null;
}

async function getLinks() {
	const res = await chrome.storage.local.get("links");
	return res.links || [];
}

async function countLinks() {
	const res = await chrome.storage.local.get("links");
	return (res.links || []).length;
}

async function deleteLink(id) {
	try {
		const links = await getLinks();
		const filtered = links.filter((l) => l.id !== id);
		await chrome.storage.local.set({ links: filtered });

		chrome.action.setBadgeText({ text: filtered.length ? String(filtered.length) : "" });

		// creare endpoint per l'eliminazione
		// const token = await getValidAccessToken(); oppure un altro metodo che verifica lo stato dell'utente
		// if (token) {
		//     await fetch(`${API_BASE}/link/${id}`, {
		//         method: "DELETE",
		//         headers: { Authorization: `Bearer ${token}` }
		//     });
		// }

		return { success: true };
	} catch (e) {
		console.error(e);
		return { success: false };
	}
}

async function handleShorten(longUrl) {
	try {
		const cookie = await chrome.cookies.get({
			url: "https://auth.ninjaconnect.io",
			name: "ninja_session"
		});
						
		const res = await fetch(`${API_BASE}/link/create`, {
			method: "POST",
			headers: {
				"Authorization": cookie ? `Bearer ${cookie.value}` : "",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				url: longUrl
			})
		});

		const data = await res.json();

		if (!res.ok) {
			throw new Error(data?.error ?? `HTTP ${res.status}`);
		}

		const {
			hostname,
			slug
		} = data.data;
		const linkId = data.data.record.id;
		if (!slug) {
			throw new Error("Invalid API response");
		}


		const short = `https://${hostname}/${slug}`;

		const links = await getLinks();

		const newItem = {
			id: linkId,
			slug,
			short,
			long: longUrl,
			isNew: true,
			createdAt: new Date().toISOString()
		};

		links.unshift(newItem);

		await chrome.storage.local.set({ links });

		chrome.action.setBadgeText({
			text: links.length.toString()
		});


		chrome.action.setBadgeBackgroundColor
			({

				color: "#FF0000"

			});
		chrome.action.setBadgeTextColor({ color: "#FFFFFF" });

		return {
			success: true,
			data: newItem
		};

	} catch (err) {
		console.error("handleShorten:", err);

		return {
			success: false,
			error: err.message
		};
	}
}

function anonymousSession() {
	return {
		authenticated: false,
		user: null,
		session: null
	};
}

async function saveSession(session) {
	if (session.authenticated && session.user) {
		await chrome.storage.local.set({ user: session.user });
	} else {
		await chrome.storage.local.remove("user");
	}
}

function notifySessionUpdate(session) {
	chrome.runtime.sendMessage({
		type: "USER_UPDATED",
		data: session
	}).catch(() => { });
}

async function login() {
	isAuthenticating = true;

	try {
		await auth.login();
		const session = await auth.getSession();

		if (!session.authenticated || !session.user) {
			throw new Error("NinjaAuth login completed without an authenticated session.");
		}
		
		await saveSession(session);
		notifySessionUpdate(session);
		return session;
	} catch (error) {
		const messageType =
			error?.code === "OAUTH_DENIED" ||
			error?.code === "AUTHORIZATION_FAILED"
				? "LOGIN_CANCELED"
				: "LOGIN_ERROR";

		chrome.runtime.sendMessage({
			type: messageType,
			error: {
				code: error?.code || "LOGIN_ERROR",
				message: error?.message || "Authentication failed."
			}
		}).catch(() => { });

		throw error;
	} finally {
		isAuthenticating = false;
	}
}

async function restoreSession() {
	try {
		// The cached profile restores Side Panel presentation only.
		// It is deliberately returned without session metadata: it must never
		// be treated as proof of a live server session or authorize protected work.
		const cachedUser = await getUser();
		if (cachedUser) {
			return {
				authenticated: true,
				user: cachedUser,
				session: null
			};
		}

		// No cached profile: resolve the authoritative server session.
		const session = await auth.getSession();
		await saveSession(session);
		return session;
	} catch (error) {
		console.error("[Background] Session restore failed:", error);
		throw error;
	}
}

async function logout() {
	await auth.logout();

	const session = anonymousSession();
	await saveSession(session);
	notifySessionUpdate(session);
	return session;
}

async function initializeAuth() {
	try {
		const session = await restoreSession();
		notifySessionUpdate(session);
	} catch (error) {
		console.error("NinjaAuth initialization could not resolve the session:", error);
	}
}
