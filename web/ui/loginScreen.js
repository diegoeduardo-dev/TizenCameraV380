"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});

    function render(container, state, actions) {
        const { el, createBadge, createButton, createTopBar, createRemoteFooter } = app.chrome;
        const { t, resolveCameraName } = app.i18n;
        const ctx = state.loginContext;
        const existingCamera = ctx.cameraId ? app.store.getCameraById(ctx.cameraId) : null;
        const source = existingCamera || state.draftCamera;

        let showPassword = Boolean(ctx.showPassword);

        const topBar = createTopBar({
            title: t("login.title"),
            subtitle: t("login.subtitle"),
            onBack: actions.goBack,
        });

        const summaryBadges = [];
        const summaryMeta = [
            source.deviceId ? t("common.deviceIdValue", { id: source.deviceId }) : null,
            source.ip || null
        ]
            .filter(Boolean)
            .join(" · ");

        const summaryName = existingCamera
            ? resolveCameraName(existingCamera)
            : source.name || t("common.camera");

        const cameraSummary = el("div", { className: "camera-summary" }, [
            el("div", { className: "camera-summary-main" }, [
                el("span", { className: "camera-summary-name", text: summaryName }),
                el("span", { className: "camera-summary-meta", text: summaryMeta || t("common.localCamera") })
            ]),
            summaryBadges.length > 0 ? el("div", { className: "discovery-item-badges" }, summaryBadges) : null
        ]);

        const errorBox = el("div", {
            id: "login-error",
            className: "notice notice-error",
            role: "alert",
            hidden: true
        });

        const userHintText = t("login.usernameHint");
        const passHintText = t("login.passwordHint");

        const userInput = el("input", {
            id: "field-login-user",
            type: "text",
            className: "input",
            placeholder: "admin",
            autocomplete: "off",
            "data-focusable": "true",
            "data-focus-id": "field-login-user",
            "data-hint-id": "hint-login-user",
            "data-default-hint": userHintText,
            onInput: (event) => {
                errorBox.hidden = true;
                app.store.setLoginContext({ username: event.target.value });
            }
        });
        userInput.value = ctx.username !== undefined && ctx.username !== null
            ? ctx.username
            : existingCamera
                ? existingCamera.username
                : "admin";

        const passInput = el("input", {
            id: "field-login-pass",
            type: showPassword ? "text" : "password",
            className: "input",
            placeholder: t("login.passwordPlaceholder"),
            autocomplete: "off",
            "data-focusable": "true",
            "data-focus-id": "field-login-pass",
            "data-default-focus": "true",
            "data-hint-id": "hint-login-pass",
            "data-default-hint": passHintText,
            onInput: (event) => {
                errorBox.hidden = true;
                app.store.setLoginContext({ password: event.target.value });
            }
        });
        passInput.value = ctx.password !== undefined && ctx.password !== null
            ? ctx.password
            : existingCamera
                ? existingCamera.password
                : "";

        const toggleVisibilityBtn = createButton({
            label: showPassword ? t("login.hide") : t("login.show"),
            icon: showPassword ? "eyeOff" : "eye",
            variant: "secondary",
            focusId: "login-toggle-password",
            ariaLabel: showPassword ? t("login.hideAria") : t("login.showAria"),
            onClick: () => {
                showPassword = !showPassword;
                app.store.setLoginContext({ showPassword });
                passInput.type = showPassword ? "text" : "password";
                toggleVisibilityBtn.setAttribute("aria-label", showPassword ? t("login.hideAria") : t("login.showAria"));
                toggleVisibilityBtn.replaceChildren(
                    app.icons.create(showPassword ? "eyeOff" : "eye"),
                    el("span", { text: showPassword ? t("login.hide") : t("login.show") })
                );
            }
        });

        function submitLogin() {
            const username = userInput.value.trim() || "admin";
            const password = passInput.value;

            if (!password) {
                errorBox.hidden = false;
                errorBox.replaceChildren(
                    app.icons.create("alert"),
                    el("div", { className: "notice-body", text: t("login.errorPasswordRequired") })
                );
                app.remoteControl.setFocus(passInput);
                return;
            }

            errorBox.hidden = true;
            actions.submit({
                id: existingCamera ? existingCamera.id : null,
                name: source.name,
                deviceId: source.deviceId,
                ip: source.ip,
                aspectRatio: source.aspectRatio || "1:1",
                username,
                password
            });
        }

        const panel = el("section", { className: "login-panel", "aria-label": t("login.formAria") }, [
            cameraSummary,
            errorBox,
            el("div", { className: "form-stack" }, [
                el("div", { className: "field" }, [
                    el("label", { className: "field-label", for: "field-login-user", text: t("login.usernameLabel") }),
                    userInput,
                    el("span", {
                        id: "hint-login-user",
                        className: "field-hint",
                        text: userHintText
                    })
                ]),
                el("div", { className: "field" }, [
                    el("label", { className: "field-label", for: "field-login-pass", text: t("login.passwordLabel") }),
                    el("div", { className: "field-row" }, [passInput, toggleVisibilityBtn]),
                    el("span", {
                        id: "hint-login-pass",
                        className: "field-hint",
                        text: passHintText
                    })
                ]),
                el("div", { className: "form-actions" }, [
                    createButton({
                        label: t("login.saveAndWatch"),
                        icon: "play",
                        variant: "primary",
                        focusId: "login-connect-watch",
                        onClick: submitLogin
                    })
                ])
            ])
        ]);

        const footer = createRemoteFooter(null, [
            { key: t("key.arrows"), label: t("hint.moveFocus") },
            { key: t("key.ok"), label: t("hint.selectOrType") },
            { key: t("key.back"), label: t("hint.closeKeyboardOrReturn") }
        ]);

        container.replaceChildren(
            el("div", { className: "screen" }, [
                topBar,
                el("main", { className: "screen-body" }, [
                    el("div", { className: "login-stage" }, [panel])
                ]),
                footer
            ])
        );
    }

    app.loginScreen = {
        render
    };
})();
