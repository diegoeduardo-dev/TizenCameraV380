"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});

    function hasTizenExit() {
        return Boolean(
            window.tizen &&
            window.tizen.application &&
            typeof window.tizen.application.getCurrentApplication === "function"
        );
    }

    function createLanguageControl(state, actions) {
        const { el, createButton } = app.chrome;
        const { t, getLanguageLabel, getSupportedLanguages } = app.i18n;
        const currentLabel = getLanguageLabel(state.language);

        const trigger = createButton({
            label: currentLabel,
            icon: "globe",
            variant: "ghost",
            size: "sm",
            extraClass: "language-trigger",
            focusId: "home-language-toggle",
            ariaLabel: t("language.controlAria", { language: currentLabel }),
            ariaHaspopup: "listbox",
            ariaExpanded: state.languageMenuOpen,
            onClick: actions.toggleLanguageMenu
        });

        const children = [trigger];

        if (state.languageMenuOpen) {
            const optionNodes = getSupportedLanguages().map((locale) => {
                const isSelected = state.language === locale;
                const optionLabel = getLanguageLabel(locale);
                return el(
                    "button",
                    {
                        type: "button",
                        role: "option",
                        lang: locale,
                        className: isSelected ? "language-option is-selected" : "language-option",
                        "data-focusable": "true",
                        "data-focus-id": "lang-option-" + locale,
                        "aria-selected": String(isSelected),
                        onClick: () => actions.selectLanguage(locale)
                    },
                    [
                        el("span", { text: optionLabel }),
                        isSelected ? app.icons.create("check", "language-option-check") : null
                    ]
                );
            });

            children.push(
                el("div", {
                    className: "language-backdrop",
                    "aria-hidden": "true",
                    onClick: actions.closeLanguageMenu
                })
            );

            children.push(
                el(
                    "div",
                    {
                        className: "language-popover",
                        role: "listbox",
                        "aria-label": t("language.listAria"),
                        "data-focus-scope": "active"
                    },
                    [
                        el("div", { className: "language-popover-title", text: t("language.menuTitle") }),
                        ...optionNodes
                    ]
                )
            );
        }

        return el("div", { className: "language-control", "data-language-control": "true" }, children);
    }

    function createCameraCard(camera, state, actions, isFirst) {
        const { el, createBadge, createButton } = app.chrome;
        const { t, resolveCameraName } = app.i18n;
        const isRemoving = state.pendingRemoveId === camera.id;
        const badges = [];

        if (!camera.password) {
            badges.push(createBadge(t("badge.sessionLoginRequired"), "accent", false, false));
        }

        const metaParts = [];
        if (camera.deviceId) {
            metaParts.push(t("common.deviceIdValue", { id: camera.deviceId }));
        }
        if (camera.ip) {
            metaParts.push(camera.ip);
        }
        metaParts.push(camera.aspectRatio);

        const actionButtons = isRemoving
            ? [
                createButton({
                    label: t("cameras.confirmRemove"),
                    icon: "trash",
                    variant: "danger",
                    size: "sm",
                    focusId: "confirm-remove-" + camera.id,
                    onClick: () => actions.confirmRemove(camera.id)
                }),
                createButton({
                    label: t("common.cancel"),
                    variant: "secondary",
                    size: "sm",
                    focusId: "cancel-remove-" + camera.id,
                    onClick: () => actions.cancelRemove(camera.id)
                })
            ]
            : [
                createButton({
                    label: camera.password ? t("cameras.watch") : t("cameras.signInAndWatch"),
                    icon: camera.password ? "play" : "lock",
                    variant: "primary",
                    size: "sm",
                    focusId: "watch-" + camera.id,
                    defaultFocus: isFirst,
                    onClick: () => actions.openCamera(camera)
                }),
                createButton({
                    label: t("cameras.cameraLogin"),
                    icon: "lock",
                    variant: "secondary",
                    size: "sm",
                    focusId: "login-" + camera.id,
                    onClick: () => actions.editLogin(camera)
                }),
                createButton({
                    label: t("cameras.remove"),
                    icon: "trash",
                    variant: "ghost",
                    size: "sm",
                    focusId: "remove-" + camera.id,
                    onClick: () => actions.requestRemove(camera.id)
                })
            ];

        return el("article", { className: "camera-card", "data-camera-id": camera.id }, [
            el("div", { className: "camera-card-header" }, [
                el("div", { className: "camera-card-identity" }, [
                    el("h2", { className: "camera-card-name", text: resolveCameraName(camera) }),
                    el("div", { className: "camera-card-meta" }, [
                        el("span", { className: "camera-card-mono", text: metaParts.join(" · ") })
                    ])
                ]),
                el("div", { className: "discovery-item-badges" }, badges)
            ]),
            el("div", { className: "camera-card-actions" }, actionButtons)
        ]);
    }

    function render(container, state, actions) {
        const { el, createButton, createTopBar, createRemoteFooter } = app.chrome;
        const { t } = app.i18n;
        const cameras = app.store.getCameras();

        const topBar = createTopBar({
            title: "TizenCameraV380",
            subtitle: t("cameras.subtitleDefault"),
            languageControl: createLanguageControl(state, actions)
        });

        const children = [topBar];

        if (cameras.length === 0) {
            const emptyState = el("section", { className: "empty-state", "aria-label": t("cameras.emptyAria") }, [
                el("div", { className: "empty-state-icon", "aria-hidden": "true" }, [
                    app.icons.create("camera", "icon-lg")
                ]),
                el("h2", { className: "empty-state-title", text: t("cameras.emptyTitle") }),
                el("p", {
                    className: "empty-state-copy",
                    text: t("cameras.emptyCopy")
                }),
                el("div", { className: "empty-state-actions" }, [
                    createButton({
                        label: t("cameras.addCamera"),
                        icon: "plus",
                        variant: "primary",
                        focusId: "empty-add-camera",
                        defaultFocus: true,
                        onClick: actions.openAddCamera
                    }),
                ])
            ]);
            children.push(el("main", { className: "screen-body" }, [emptyState]));
        } else {
            const toolbar = el("div", { className: "toolbar" }, [
                el("div", { className: "toolbar-actions" }, [
                    createButton({
                        label: t("cameras.addCamera"),
                        icon: "plus",
                        variant: "primary",
                        size: "sm",
                        focusId: "toolbar-add-camera",
                        onClick: actions.openAddCamera
                    }),
                ]),
                el("span", {
                    className: "screen-subtitle",
                    text: cameras.length === 1
                        ? t("cameras.countOne")
                        : t("cameras.countMany", { count: cameras.length })
                })
            ]);

            const grid = el(
                "section",
                { className: "camera-grid", "aria-label": t("cameras.gridAria") },
                cameras.map((cam, index) => createCameraCard(cam, state, actions, index === 0))
            );

            children.push(toolbar);
            children.push(el("main", { className: "screen-body" }, [grid]));
        }
        const footerNote = t("cameras.footerDefault");

        const hints = [
            { key: t("key.arrows"), label: t("hint.navigate") },
            { key: t("key.ok"), label: t("hint.select") }
        ];
        if (state.languageMenuOpen) {
            hints.push({ key: t("key.back"), label: t("hint.closeLanguageMenu") });
        } else if (state.pendingRemoveId) {
            hints.push({ key: t("key.back"), label: t("hint.cancelRemoval") });
        } else if (hasTizenExit()) {
            hints.push({ key: t("key.back"), label: t("hint.exitApp") });
        }

        children.push(createRemoteFooter(footerNote, hints));

        container.replaceChildren(el("div", { className: "screen" }, children));
    }

    app.camerasScreen = {
        render
    };
})();
