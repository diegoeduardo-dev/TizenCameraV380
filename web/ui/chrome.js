"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});

    function el(tag, attrs, children) {
        const node = document.createElement(tag);
        if (attrs) {
            const keys = Object.keys(attrs);
            for (let i = 0; i < keys.length; i += 1) {
                const key = keys[i];
                const value = attrs[key];
                if (value === undefined || value === null || value === false) {
                    continue;
                }
                if (key === "className") {
                    node.className = value;
                } else if (key === "text") {
                    node.textContent = value;
                } else if (key.startsWith("on") && typeof value === "function") {
                    node.addEventListener(key.slice(2).toLowerCase(), value);
                } else if (key === "disabled" && value === true) {
                    node.disabled = true;
                } else {
                    node.setAttribute(key, value === true ? "" : String(value));
                }
            }
        }
        if (children) {
            const list = Array.isArray(children) ? children : [children];
            for (let i = 0; i < list.length; i += 1) {
                const child = list[i];
                if (child === null || child === undefined || child === false) {
                    continue;
                }
                if (typeof child === "string" || typeof child === "number") {
                    node.appendChild(document.createTextNode(String(child)));
                } else {
                    node.appendChild(child);
                }
            }
        }
        return node;
    }

    function padTwo(value) {
        return value < 10 ? "0" + value : String(value);
    }

    function formatTime(date, includeSeconds) {
        const base = padTwo(date.getHours()) + ":" + padTwo(date.getMinutes());
        return includeSeconds ? base + ":" + padTwo(date.getSeconds()) : base;
    }

    function formatDate(date) {
        return app.i18n.formatDate(date);
    }

    function createBadge(text, variant, withDot, pulse) {
        const children = [];
        if (withDot) {
            children.push(
                el("span", {
                    className: pulse ? "status-dot status-dot-pulse" : "status-dot",
                    "aria-hidden": "true"
                })
            );
        }
        children.push(text);
        return el("span", { className: "badge badge-" + (variant || "neutral") }, children);
    }

    function createButton(options) {
        const children = [];
        if (options.icon) {
            children.push(app.icons.create(options.icon));
        }
        if (options.label) {
            children.push(el("span", { text: options.label }));
        }
        const classes = ["btn", "btn-" + (options.variant || "secondary")];
        if (options.size === "sm") {
            classes.push("btn-sm");
        }
        if (options.active) {
            classes.push("btn-active-pill");
        }
        if (options.extraClass) {
            classes.push(options.extraClass);
        }
        return el(
            "button",
            {
                type: options.type || "button",
                className: classes.join(" "),
                role: options.role || null,
                lang: options.lang || null,
                "data-focusable": "true",
                "data-focus-id": options.focusId || null,
                "data-default-focus": options.defaultFocus ? "true" : null,
                "aria-label": options.ariaLabel || null,
                "aria-pressed": options.pressed !== undefined ? String(Boolean(options.pressed)) : null,
                "aria-haspopup": options.ariaHaspopup || null,
                "aria-expanded": options.ariaExpanded !== undefined ? String(Boolean(options.ariaExpanded)) : null,
                "aria-selected": options.ariaSelected !== undefined ? String(Boolean(options.ariaSelected)) : null,
                disabled: Boolean(options.disabled),
                onClick: options.onClick
            },
            children
        );
    }

    function createTopBar(options) {
        const now = new Date();
        const leftChildren = [];

        if (options.onBack) {
            leftChildren.push(
                createButton({
                    label: app.i18n.t("common.back"),
                    icon: "back",
                    variant: "ghost",
                    size: "sm",
                    focusId: "topbar-back",
                    onClick: options.onBack
                })
            );
        } else {
            leftChildren.push(
                el("div", { className: "brand-emblem", "aria-hidden": "true" }, [
                    app.icons.create("camera")
                ])
            );
        }

        const titleChildren = [el("h1", { className: "screen-title", text: options.title })];
        if (options.subtitle) {
            titleChildren.push(el("p", { className: "screen-subtitle", text: options.subtitle }));
        }
        leftChildren.push(el("div", { className: "topbar-title-group" }, titleChildren));

        const rightChildren = [];
        if (options.languageControl) {
            rightChildren.push(options.languageControl);
        }
        rightChildren.push(
            el("div", {
                className: "topbar-clock tabular",
                "data-clock": "hm",
                text: formatTime(now, false)
            })
        );

        return el("header", { className: "topbar" }, [
            el("div", { className: "topbar-left" }, leftChildren),
            el("div", { className: "topbar-right" }, rightChildren)
        ]);
    }

    function createRemoteFooter(statusNote, customHints) {
        const hints = customHints || [
            { key: app.i18n.t("key.arrows"), label: app.i18n.t("hint.navigate") },
            { key: app.i18n.t("key.ok"), label: app.i18n.t("hint.select") },
            { key: app.i18n.t("key.back"), label: app.i18n.t("hint.return") }
        ];

        const hintNodes = hints.map((hint) =>
            el("span", { className: "remote-hint" }, [
                el("span", { className: "keycap", text: hint.key }),
                el("span", { text: hint.label })
            ])
        );

        return el("footer", { className: "remote-footer" }, [
            el("div", { className: "remote-hints" }, hintNodes),
            statusNote ? el("span", { className: "remote-status-note", text: statusNote }) : null
        ]);
    }

    function updateClocks() {
        const now = new Date();
        const hm = formatTime(now, false);
        const hms = formatTime(now, true);
        const dateStr = formatDate(now);

        const hmNodes = document.querySelectorAll("[data-clock='hm']");
        for (let i = 0; i < hmNodes.length; i += 1) {
            hmNodes[i].textContent = hm;
        }
        const hmsNodes = document.querySelectorAll("[data-clock='hms']");
        for (let i = 0; i < hmsNodes.length; i += 1) {
            hmsNodes[i].textContent = hms;
        }
        const dateNodes = document.querySelectorAll("[data-clock='date']");
        for (let i = 0; i < dateNodes.length; i += 1) {
            dateNodes[i].textContent = dateStr;
        }
    }

    app.chrome = {
        el,
        formatTime,
        formatDate,
        createBadge,
        createButton,
        createTopBar,
        createRemoteFooter,
        updateClocks
    };
})();
