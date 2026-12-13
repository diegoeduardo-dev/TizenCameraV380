"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    const STORAGE_LANGUAGE_KEY = "tizen_camera_v380.language.v1";
    const DEFAULT_LANGUAGE = "en-US";
    const SUPPORTED_LANGUAGES = ["en-US", "pt-BR"];

    function isSupportedLanguage(code) {
        return SUPPORTED_LANGUAGES.indexOf(code) !== -1;
    }

    function loadSavedLanguage() {
        try {
            const saved = window.localStorage.getItem(STORAGE_LANGUAGE_KEY);
            if (isSupportedLanguage(saved)) {
                return saved;
            }
        } catch (error) {
            return DEFAULT_LANGUAGE;
        }
        return DEFAULT_LANGUAGE;
    }

    function persistLanguage(locale) {
        try {
            window.localStorage.setItem(STORAGE_LANGUAGE_KEY, locale);
        } catch (error) {
            console.error("Failed to save language preference:", error);
        }
    }

    let currentLanguage = loadSavedLanguage();

    function applyDocumentLanguage(locale) {
        if (document && document.documentElement) {
            document.documentElement.lang = locale;
        }
    }

    applyDocumentLanguage(currentLanguage);

    function getLanguage() {
        return currentLanguage;
    }

    function setLanguage(locale) {
        if (!isSupportedLanguage(locale)) {
            return currentLanguage;
        }
        currentLanguage = locale;
        persistLanguage(locale);
        applyDocumentLanguage(locale);
        return currentLanguage;
    }

    function getSupportedLanguages() {
        return SUPPORTED_LANGUAGES.slice();
    }

    function lookup(locale, key) {
        const catalog = app.i18nCatalog || {};
        const bundle = catalog[locale];
        if (bundle && Object.prototype.hasOwnProperty.call(bundle, key)) {
            return bundle[key];
        }
        const fallback = catalog[DEFAULT_LANGUAGE];
        if (fallback && Object.prototype.hasOwnProperty.call(fallback, key)) {
            return fallback[key];
        }
        return key;
    }

    function t(key, params) {
        const template = lookup(currentLanguage, key);
        if (typeof template !== "string") {
            return template;
        }
        if (!params) {
            return template;
        }
        return template.replace(/\{(\w+)\}/g, (match, name) => {
            if (Object.prototype.hasOwnProperty.call(params, name)) {
                return String(params[name]);
            }
            return match;
        });
    }

    function getLanguageLabel(locale) {
        return t("language.name." + locale);
    }

    function padTwo(value) {
        return value < 10 ? "0" + value : String(value);
    }

    function formatDate(date) {
        const months = lookup(currentLanguage, "date.months");
        const month = Array.isArray(months) ? months[date.getMonth()] || "" : "";
        return t("date.format", {
            month,
            day: padTwo(date.getDate()),
            year: date.getFullYear()
        });
    }

    function resolveCameraName(camera) {
        if (!camera) {
            return t("common.camera");
        }
        return camera.name || t("common.camera");
    }

    function resolveDiscoveryName(item) {
        if (!item) {
            return t("common.camera");
        }
        if (item.suggestedNameKey) {
            return t(item.suggestedNameKey);
        }
        return item.suggestedName || t("common.camera");
    }

    function resolveDiscoveryProtocol(item) {
        if (!item) {
            return "";
        }
        if (item.protocolKey) {
            return t(item.protocolKey);
        }
        return item.protocol || "";
    }

    app.i18n = {
        DEFAULT_LANGUAGE,
        STORAGE_LANGUAGE_KEY,
        isSupportedLanguage,
        getLanguage,
        setLanguage,
        getSupportedLanguages,
        getLanguageLabel,
        t,
        formatDate,
        resolveCameraName,
        resolveDiscoveryName,
        resolveDiscoveryProtocol
    };
})();
