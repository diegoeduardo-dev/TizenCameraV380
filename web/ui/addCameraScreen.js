"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});

    function isValidIpv4(value) {
        const ipv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
        return ipv4.test(value);
    }

    function isValidDeviceId(value) {
        const trimmed = value.trim();
        if (!/^\d{1,10}$/.test(trimmed)) {
            return false;
        }
        const numeric = Number(trimmed);
        return Number.isSafeInteger(numeric) && numeric > 0 && numeric <= 4294967295;
    }

    function buildDiscoveryChildren(state, actions) {
        const { el, createBadge, createButton } = app.chrome;
        const { t, resolveDiscoveryName, resolveDiscoveryProtocol } = app.i18n;
        const discovery = state.discovery;

        const discoveryActive = discovery.available || discovery.scanning;
        const discoveryNoticeClass = discoveryActive ? "notice" : "notice notice-warn";
        const discoveryNoticeText = t(discovery.messageKey || "addCamera.discoveryIdle");
        const searchLabel = "addCamera.findCamerasBtn";
        const searchButton = createButton({
            label: t(discovery.scanning ? "addCamera.searchingBtn" : searchLabel),
            icon: "refresh",
            variant: "secondary",
            size: "sm",
            focusId: "discovery-search-again",
            onClick: actions.searchAgain
        });
        searchButton.setAttribute("aria-disabled", String(discovery.scanning));

        const children = [
            el("div", { className: "panel-header" }, [
                el("h2", { className: "panel-title", text: t("addCamera.discoveryTitle") }),
                searchButton
            ]),
            el("div", { className: discoveryNoticeClass, role: "status" }, [
                app.icons.create(discoveryActive ? "wifi" : "alert"),
                el("div", { className: "notice-body", text: discoveryNoticeText })
            ])
        ];

        if (!discovery.scanning && discovery.items.length > 0) {
            const listNodes = discovery.items.map((item, index) => {
                const key = item.discoveryKey || (item.ip + "-" + item.deviceId);
                const isSelected = discovery.selectedKey === key;
                const badges = [];
                if (!item.deviceId) {
                    badges.push(createBadge(t("badge.deviceIdNeeded"), "neutral", false, false));
                }
                if (isSelected) {
                    badges.push(
                        el("span", { className: "badge badge-accent" }, [
                            app.icons.create("check"),
                            t("badge.selected")
                        ])
                    );
                }

                const protocol = resolveDiscoveryProtocol(item);
                const metaLine = item.deviceId
                    ? t("addCamera.metaWithId", { id: item.deviceId, ip: item.ip, protocol })
                    : t("addCamera.metaWithoutId", { ip: item.ip, protocol });

                return el(
                    "button",
                    {
                        type: "button",
                        className: isSelected ? "discovery-item is-selected" : "discovery-item",
                        "data-focusable": "true",
                        "data-focus-id": "discovered-" + key,
                        "data-default-focus": index === 0 ? "true" : null,
                        "aria-pressed": String(isSelected),
                        onClick: () => actions.selectDiscovered(item)
                    },
                    [
                        el("div", { className: "discovery-item-info" }, [
                            el("span", { className: "discovery-item-name", text: resolveDiscoveryName(item) }),
                            el("span", { className: "discovery-item-meta", text: metaLine })
                        ]),
                        el("div", { className: "discovery-item-badges" }, badges)
                    ]
                );
            });

            children.push(
                el("div", { className: "discovery-list", "aria-label": t("addCamera.discoveredAria") }, listNodes)
            );
        }

        return children;
    }

    function syncFormFromDraft(draft) {
        const nameInput = document.getElementById("field-camera-name");
        const deviceIdInput = document.getElementById("field-device-id");
        const ipInput = document.getElementById("field-camera-ip");
        const errorBox = document.getElementById("add-camera-error");

        if (nameInput) {
            nameInput.value = draft.name || "";
        }
        if (deviceIdInput) {
            deviceIdInput.value = draft.deviceId || "";
        }
        if (ipInput) {
            ipInput.value = draft.ip || "";
        }
        if (errorBox) {
            errorBox.hidden = true;
        }
    }

    function updateDiscoveryPanel(state, actions, preferredSelector) {
        const panel = document.getElementById("discovery-panel");
        if (!panel) {
            return false;
        }

        const wasEditing = app.remoteControl.isEditing();
        const activeFocusEl = app.remoteControl.getCurrentFocusElement();
        const activeFocusId = app.remoteControl.getCurrentFocusId();
        const focusWasInsideDiscovery = Boolean(activeFocusEl && panel.contains(activeFocusEl));

        panel.replaceChildren(...buildDiscoveryChildren(state, actions));

        if (wasEditing || (activeFocusEl && !focusWasInsideDiscovery && activeFocusEl.isConnected)) {
            return true;
        }

        if (preferredSelector) {
            const preferred = panel.querySelector(preferredSelector);
            if (preferred && !preferred.disabled) {
                app.remoteControl.setFocus(preferred);
                return true;
            }
        }

        if (activeFocusId) {
            const same = panel.querySelector("[data-focus-id='" + CSS.escape(activeFocusId) + "']");
            if (same && !same.disabled) {
                app.remoteControl.setFocus(same);
                return true;
            }
        }

        const firstItem = panel.querySelector("[data-focusable='true']:not([disabled])");
        if (firstItem) {
            app.remoteControl.setFocus(firstItem);
            return true;
        }

        const nameInput = document.getElementById("field-camera-name");
        if (nameInput) {
            app.remoteControl.setFocus(nameInput);
        }
        return true;
    }

    function render(container, state, actions) {
        const { el, createButton, createTopBar, createRemoteFooter } = app.chrome;
        const { t } = app.i18n;
        const draft = state.draftCamera;

        const topBar = createTopBar({
            title: t("addCamera.title"),
            subtitle: t("addCamera.subtitleDefault"),
            onBack: actions.goBack,
        });

        const discoveryPanel = el(
            "section",
            {
                id: "discovery-panel",
                className: "panel",
                "aria-label": t("addCamera.discoveryAria")
            },
            buildDiscoveryChildren(state, actions)
        );

        const errorBox = el("div", {
            id: "add-camera-error",
            className: "notice notice-error",
            role: "alert",
            hidden: true
        });

        const nameHintText = t("addCamera.nameHint");
        const deviceIdHintText = t("addCamera.deviceIdHint");
        const ipHintText = t("addCamera.ipHint");

        const nameInput = el("input", {
            id: "field-camera-name",
            type: "text",
            className: "input",
            value: draft.name,
            placeholder: t("addCamera.namePlaceholder"),
            autocomplete: "off",
            "data-focusable": "true",
            "data-focus-id": "field-camera-name",
            "data-default-focus": "true",
            "data-hint-id": "hint-camera-name",
            "data-default-hint": nameHintText,
            onInput: (event) => {
                errorBox.hidden = true;
                app.store.updateDraft({ name: event.target.value });
            }
        });
        nameInput.value = draft.name;

        const deviceIdInput = el("input", {
            id: "field-device-id",
            type: "text",
            inputmode: "numeric",
            className: "input",
            value: draft.deviceId,
            placeholder: t("addCamera.deviceIdPlaceholder"),
            autocomplete: "off",
            "data-focusable": "true",
            "data-focus-id": "field-device-id",
            "data-hint-id": "hint-device-id",
            "data-default-hint": deviceIdHintText,
            onInput: (event) => {
                errorBox.hidden = true;
                app.store.updateDraft({ deviceId: event.target.value });
            }
        });
        deviceIdInput.value = draft.deviceId;

        const ipInput = el("input", {
            id: "field-camera-ip",
            type: "text",
            className: "input",
            value: draft.ip,
            placeholder: t("addCamera.ipPlaceholder"),
            autocomplete: "off",
            "data-focusable": "true",
            "data-focus-id": "field-camera-ip",
            "data-hint-id": "hint-camera-ip",
            "data-default-hint": ipHintText,
            onInput: (event) => {
                errorBox.hidden = true;
                app.store.updateDraft({ ip: event.target.value, discoveryIdentity: "" });
            }
        });
        ipInput.value = draft.ip;

        function showValidationError(message, focusTarget) {
            errorBox.hidden = false;
            errorBox.replaceChildren(
                app.icons.create("alert"),
                el("div", { className: "notice-body", text: message })
            );
            if (focusTarget) {
                app.remoteControl.setFocus(focusTarget);
            }
        }

        function handleContinue() {
            const name = nameInput.value.trim();
            const deviceId = deviceIdInput.value.trim();
            const ip = ipInput.value.trim();

            app.store.updateDraft({ name, deviceId, ip });

            if (!name) {
                showValidationError(t("addCamera.errorNameRequired"), nameInput);
                return;
            }
            if (!deviceId) {
                showValidationError(t("addCamera.errorDeviceIdRequired"), deviceIdInput);
                return;
            }
            if (!isValidDeviceId(deviceId)) {
                showValidationError(t("addCamera.errorDeviceIdInvalid"), deviceIdInput);
                return;
            }
            if (!isValidIpv4(ip)) {
                showValidationError(t("addCamera.errorIpInvalid"), ipInput);
                return;
            }
            errorBox.hidden = true;
            actions.continueToLogin();
        }

        const formPanel = el("section", { className: "panel", "aria-label": t("addCamera.formAria") }, [
            el("div", { className: "panel-header" }, [
                el("h2", { className: "panel-title", text: t("addCamera.formTitle") })
            ]),
            errorBox,
            el("div", { className: "form-stack" }, [
                el("div", { className: "field" }, [
                    el("label", { className: "field-label", for: "field-camera-name", text: t("addCamera.nameLabel") }),
                    nameInput,
                    el("span", {
                        id: "hint-camera-name",
                        className: "field-hint",
                        text: nameHintText
                    })
                ]),
                el("div", { className: "field" }, [
                    el("label", { className: "field-label", for: "field-device-id", text: t("addCamera.deviceIdLabel") }),
                    deviceIdInput,
                    el("span", {
                        id: "hint-device-id",
                        className: "field-hint",
                        text: deviceIdHintText
                    })
                ]),
                el("div", { className: "field" }, [
                    el("label", { className: "field-label", for: "field-camera-ip", text: t("addCamera.ipLabel") }),
                    ipInput,
                    el("span", {
                        id: "hint-camera-ip",
                        className: "field-hint",
                        text: ipHintText
                    })
                ]),
                el("div", { className: "form-actions" }, [
                    createButton({
                        label: t("addCamera.continueToLogin"),
                        icon: "lock",
                        variant: "primary",
                        focusId: "add-continue-login",
                        onClick: handleContinue
                    }),
                    createButton({
                        label: t("common.cancel"),
                        variant: "secondary",
                        focusId: "add-cancel",
                        onClick: actions.goBack
                    })
                ])
            ])
        ]);

        const workspace = el("main", { className: "screen-body" }, [
            el("div", { className: "split-workspace" }, [discoveryPanel, formPanel])
        ]);

        const footer = createRemoteFooter(t("addCamera.footerNote"), [
            { key: t("key.arrows"), label: t("hint.moveFocus") },
            { key: t("key.ok"), label: t("hint.selectOrEdit") },
            { key: t("key.back"), label: t("hint.closeKeyboardOrReturn") }
        ]);

        container.replaceChildren(el("div", { className: "screen" }, [topBar, workspace, footer]));
    }

    app.addCameraScreen = {
        render,
        updateDiscoveryPanel,
        syncFormFromDraft
    };
})();
