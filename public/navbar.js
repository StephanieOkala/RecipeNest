/* LOAD THE SAVED RECIPE NEST THEME */
(function () {
    const savedTheme = localStorage.getItem("recipenest-theme") || "light";

    document.documentElement.setAttribute(
        "data-theme",
        savedTheme === "dark" ? "dark" : "light"
    );
})();


document.addEventListener("DOMContentLoaded", async () => {
    const oldHeader = document.querySelector("body > header");

    try {
        const response = await fetch("/navbar.html");

        if (!response.ok) {
            throw new Error("Could not load the shared navbar.");
        }

        const html = await response.text();
        const temporary = document.createElement("div");
        temporary.innerHTML = html;

        const newHeader = temporary.querySelector(".rn-header");

        if (!newHeader) {
            throw new Error("Navbar HTML is missing.");
        }

        document.body.prepend(newHeader);

        if (oldHeader && oldHeader !== newHeader) {
            oldHeader.style.display = "none";
        }

        setupNavbar();

    } catch (error) {
        console.error("Navbar error:", error);
    }
});


function setupNavbar() {
    const nav = document.getElementById("rnNav");
    const menuButton = document.getElementById("rnMenuButton");
    const themeButton = document.getElementById("rnThemeToggle");
    const account = document.getElementById("rnAccount");
    const mobileAccount = document.getElementById("rnMobileAccount");

    // MOBILE MENU
    if (nav && menuButton) {
        menuButton.addEventListener("click", () => {
            const isOpen = nav.classList.toggle("open");

            menuButton.textContent = isOpen ? "✕" : "☰";
            menuButton.setAttribute("aria-expanded", String(isOpen));
        });

        nav.querySelectorAll("a").forEach(link => {
            link.addEventListener("click", () => {
                nav.classList.remove("open");
                menuButton.textContent = "☰";
                menuButton.setAttribute("aria-expanded", "false");
            });
        });
    }

    // DARK/LIGHT MODE
    if (themeButton) {
        function updateThemeButton() {
            const theme = document.documentElement.getAttribute("data-theme");

            themeButton.textContent = theme === "dark" ? "☀️" : "🌙";
            themeButton.setAttribute(
                "aria-label",
                theme === "dark"
                    ? "Switch to light mode"
                    : "Switch to dark mode"
            );
        }

        updateThemeButton();

        themeButton.addEventListener("click", () => {
            const currentTheme =
                document.documentElement.getAttribute("data-theme") || "light";

            const newTheme = currentTheme === "dark" ? "light" : "dark";

            document.documentElement.setAttribute("data-theme", newTheme);
            localStorage.setItem("recipenest-theme", newTheme);

            updateThemeButton();
        });
    }

    // CHECK LOGGED-IN USER
    loadNavbarUser(account, mobileAccount);

    // NOTIFICATIONS
    setupNavbarNotifications();
}


// ACCOUNT FUNCTIONS

function createLogoutButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Log out";
    button.addEventListener("click", logoutNavbarUser);

    return button;
}


function createAccountLink(text, href) {
    const link = document.createElement("a");
    link.textContent = text;
    link.href = href;

    return link;
}


function showLoggedOutAccount(account, mobileAccount) {
    if (mobileAccount) {
        mobileAccount.innerHTML = "";

        mobileAccount.append(
            createAccountLink("Log in", "/login.html"),
            createAccountLink("Create account", "/register.html")
        );
    }
}


async function loadNavbarUser(account, mobileAccount) {
    try {
        const response = await fetch("/api/auth/me");

        if (!response.ok) {
            showLoggedOutAccount(account, mobileAccount);
            return;
        }

        const user = await response.json();

        // DESKTOP ACCOUNT
        if (account) {
            account.innerHTML = "";

            const username = document.createElement("span");
            username.textContent = user.username || "My account";
            username.style.cssText = "font-size:13px;color:#32734b";

            account.append(username, createLogoutButton());
        }

        // MOBILE ACCOUNT
        if (mobileAccount) {
            mobileAccount.innerHTML = "";

            const mobileUsername = document.createElement("span");
            mobileUsername.textContent = user.username || "My account";
            mobileUsername.style.cssText = "font-size:13px;color:#32734b";

            mobileAccount.append(
                mobileUsername,
                createLogoutButton()
            );
        }

    } catch (error) {
        console.error("Could not load account:", error);
        showLoggedOutAccount(account, mobileAccount);
    }
}


async function logoutNavbarUser() {
    try {
        const response = await fetch("/api/auth/logout", {
            method: "POST"
        });

        if (!response.ok) {
            throw new Error("Could not log out.");
        }

        window.location.href = "/index.html";

    } catch (error) {
        alert(error.message);
    }
}


// NOTIFICATION FUNCTIONS

function safeNotificationLink(link) {
    if (!link) return "/index.html";

    try {
        const url = new URL(link, window.location.origin);

        if (url.origin !== window.location.origin) {
            return "/index.html";
        }

        return url.pathname + url.search + url.hash;

    } catch {
        return "/index.html";
    }
}


async function setupNavbarNotifications() {
    const wrap = document.getElementById("rnNotificationWrap");
    const button = document.getElementById("rnNotificationButton");
    const panel = document.getElementById("rnNotificationPanel");
    const list = document.getElementById("rnNotificationList");
    const count = document.getElementById("rnNotificationCount");
    const markAll = document.getElementById("rnMarkAllRead");

    if (!wrap || !button || !panel || !list || !count || !markAll) {
        return;
    }

    try {
        const loginResponse = await fetch("/api/auth/me");

        if (!loginResponse.ok) return;

        wrap.hidden = false;

        async function loadNotifications() {
            try {
                const response = await fetch("/api/notifications");
                const data = await response.json();

                if (!response.ok) {
                    throw new Error(
                        data.message || "Could not load notifications."
                    );
                }

                const notifications = Array.isArray(data.notifications)
                    ? data.notifications
                    : [];

                const unread = Number(data.unreadCount || 0);

                count.textContent = unread > 99 ? "99+" : unread;
                count.hidden = unread === 0;

                list.innerHTML = "";

                if (!notifications.length) {
                    list.innerHTML =
                        '<p class="rn-empty">You have no notifications yet.</p>';
                    return;
                }

                notifications.forEach(item => {
                    const notification = document.createElement("button");
                    notification.type = "button";

                    notification.className =
                        "rn-notification-item" +
                        (Number(item.is_read) === 0 ? " unread" : "");

                    const actor = document.createElement("strong");
                    actor.textContent = item.actor_username || "Someone";

                    const message = document.createElement("span");
                    message.textContent =
                        " " + (item.message || "interacted with you.");

                    const time = document.createElement("span");
                    time.className = "rn-notification-time";

                    const date = new Date(item.created_at);

                    time.textContent = Number.isNaN(date.getTime())
                        ? ""
                        : date.toLocaleString();

                    notification.append(actor, message, time);

                    notification.addEventListener("click", async () => {
                        if (Number(item.is_read) === 0) {
                            await fetch(
                                `/api/notifications/${encodeURIComponent(item.id)}/read`,
                                { method: "PATCH" }
                            );
                        }

                        window.location.href =
                            safeNotificationLink(item.link);
                    });

                    list.appendChild(notification);
                });

            } catch (error) {
                console.error("Notification error:", error);
                list.textContent = "Could not load notifications.";
            }
        }

        button.addEventListener("click", async () => {
            const opening = panel.hidden;

            panel.hidden = !opening;
            button.setAttribute("aria-expanded", String(opening));

            if (opening) {
                await loadNotifications();
            }
        });

        markAll.addEventListener("click", async () => {
            try {
                const response = await fetch("/api/notifications/read-all", {
                    method: "PATCH"
                });

                if (!response.ok) {
                    throw new Error("Could not mark notifications as read.");
                }

                await loadNotifications();

            } catch (error) {
                alert(error.message);
            }
        });

        document.addEventListener("click", event => {
            if (!wrap.contains(event.target)) {
                panel.hidden = true;
                button.setAttribute("aria-expanded", "false");
            }
        });

        await loadNotifications();

        // REFRESH NOTIFICATIONS EVERY 30 SECONDS
        setInterval(loadNotifications, 30000);

    } catch (error) {
        console.error("Could not initialise notifications:", error);
    }
}
