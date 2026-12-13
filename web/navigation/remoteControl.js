"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    const TIZEN_RETURN_CODE = 10009;
    const TIZEN_IME_DONE_CODE = 65376;
    const TIZEN_IME_CANCEL_CODE = 65385;

    let currentFocused = null;
    let editingInput = null;
    let backHandler = null;
    let wakeOverlayHandler = null;

    function getKeyCode(event) {
        return event.keyCode || event.which || 0;
    }

    function isBackKey(event) {
        const code = getKeyCode(event);
        return (
            event.key === "Escape" ||
            event.key === "XF86Back" ||
            event.key === "BrowserBack" ||
            event.key === "GoBack" ||
            code === TIZEN_RETURN_CODE
        );
    }

    function isImeDoneKey(event) {
        return getKeyCode(event) === TIZEN_IME_DONE_CODE;
    }

    function isImeCancelKey(event) {
        return getKeyCode(event) === TIZEN_IME_CANCEL_CODE;
    }

    function isSelectKey(event) {
        return event.key === "Enter" || event.key === "Select" || getKeyCode(event) === 13;
    }

    function getDirection(event) {
        const code = getKeyCode(event);
        if (event.key === "ArrowUp" || code === 38) {
            return "up";
        }
        if (event.key === "ArrowDown" || code === 40) {
            return "down";
        }
        if (event.key === "ArrowLeft" || code === 37) {
            return "left";
        }
        if (event.key === "ArrowRight" || code === 39) {
            return "right";
        }
        return null;
    }

    function isElementVisible(element) {
        if (!element || !element.isConnected || element.disabled) {
            return false;
        }
        if (element.closest("[data-focus-hidden='true']")) {
            return false;
        }
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") {
            return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function getActiveFocusScope() {
        return document.querySelector("[data-focus-scope='active']");
    }

    function isWithinActiveScope(element) {
        const scope = getActiveFocusScope();
        return !scope || Boolean(element && scope.contains(element));
    }

    function getFocusables() {
        const scope = getActiveFocusScope();
        const root = scope || document;
        const nodes = root.querySelectorAll("[data-focusable='true']");
        const visible = [];
        for (let i = 0; i < nodes.length; i += 1) {
            if (isElementVisible(nodes[i])) {
                visible.push(nodes[i]);
            }
        }
        return visible;
    }

    function clearCardFocusClasses() {
        const cards = document.querySelectorAll(".camera-card.is-card-focused");
        for (let i = 0; i < cards.length; i += 1) {
            cards[i].classList.remove("is-card-focused");
        }
    }

    function updateInputHint(input, active) {
        const hintId = input && input.getAttribute("data-hint-id");
        if (!hintId) {
            return;
        }
        const hintEl = document.getElementById(hintId);
        if (!hintEl) {
            return;
        }
        if (active) {
            hintEl.textContent = app.i18n.t("remote.keyboardActive");
            hintEl.classList.add("field-hint-active");
        } else {
            hintEl.textContent = input.getAttribute("data-default-hint") || "";
            hintEl.classList.remove("field-hint-active");
        }
    }

    function highlightTarget(element) {
        if (currentFocused && currentFocused !== element) {
            currentFocused.classList.remove("is-focused");
        }
        clearCardFocusClasses();
        currentFocused = element;
        if (element) {
            element.classList.add("is-focused");
            const parentCard = element.closest(".camera-card");
            if (parentCard) {
                parentCard.classList.add("is-card-focused");
            }
            if (typeof element.scrollIntoView === "function") {
                element.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
        }
    }

    function exitEditing(keepHighlight) {
        if (!editingInput) {
            return;
        }
        const prev = editingInput;
        editingInput = null;
        prev.classList.remove("is-editing");
        updateInputHint(prev, false);
        if (document.activeElement === prev) {
            prev.blur();
        }
        if (keepHighlight && isElementVisible(prev)) {
            highlightTarget(prev);
        }
    }

    function enterEditing(input) {
        if (!input || input.tagName !== "INPUT") {
            return;
        }
        if (editingInput && editingInput !== input) {
            exitEditing(false);
        }
        highlightTarget(input);
        editingInput = input;
        input.classList.add("is-editing");
        if (document.activeElement !== input) {
            input.focus({ preventScroll: true });
            try {
                const length = input.value.length;
                input.setSelectionRange(length, length);
            } catch (error) {
                updateInputHint(input, true);
                return;
            }
        }
        updateInputHint(input, true);
    }

    function setFocus(element) {
        if (!isElementVisible(element) || !isWithinActiveScope(element)) {
            return false;
        }
        if (editingInput && editingInput !== element) {
            exitEditing(false);
        }
        highlightTarget(element);
        if (element.tagName === "INPUT") {
            if (document.activeElement && document.activeElement !== document.body && document.activeElement.blur) {
                document.activeElement.blur();
            }
        } else {
            element.focus({ preventScroll: true });
        }
        return true;
    }

    function focusDefault(preferredSelector) {
        exitEditing(false);
        if (preferredSelector) {
            const preferred = document.querySelector(preferredSelector);
            if (isElementVisible(preferred) && isWithinActiveScope(preferred)) {
                return setFocus(preferred);
            }
        }
        const defaultEl = document.querySelector("[data-default-focus='true']");
        if (isElementVisible(defaultEl) && isWithinActiveScope(defaultEl)) {
            return setFocus(defaultEl);
        }
        const list = getFocusables();
        if (list.length > 0) {
            return setFocus(list[0]);
        }
        highlightTarget(null);
        return false;
    }

    function scoreCandidate(from, rect, direction) {
        const horizontal = direction === "left" || direction === "right";
        const positive = direction === "right" || direction === "down";

        const fromPrimaryStart = horizontal ? from.left : from.top;
        const fromPrimaryEnd = horizontal ? from.right : from.bottom;
        const fromCrossStart = horizontal ? from.top : from.left;
        const fromCrossEnd = horizontal ? from.bottom : from.right;

        const rectPrimaryStart = horizontal ? rect.left : rect.top;
        const rectPrimaryEnd = horizontal ? rect.right : rect.bottom;
        const rectCrossStart = horizontal ? rect.top : rect.left;
        const rectCrossEnd = horizontal ? rect.bottom : rect.right;

        const centerDelta = (rectPrimaryStart + rectPrimaryEnd) / 2 - (fromPrimaryStart + fromPrimaryEnd) / 2;
        if (positive) {
            if (rectPrimaryStart < fromPrimaryStart + 4 || centerDelta <= 4) {
                return null;
            }
        } else if (rectPrimaryEnd > fromPrimaryEnd - 4 || centerDelta >= -4) {
            return null;
        }

        const primaryGap = positive
            ? Math.max(0, rectPrimaryStart - fromPrimaryEnd)
            : Math.max(0, fromPrimaryStart - rectPrimaryEnd);
        const primary = primaryGap + Math.abs(centerDelta) * 0.15;

        const secondary = rectCrossEnd < fromCrossStart
            ? fromCrossStart - rectCrossEnd
            : rectCrossStart > fromCrossEnd
                ? rectCrossStart - fromCrossEnd
                : 0;

        const tieBreaker = Math.abs(rectCrossStart - fromCrossStart) * 0.18;
        const overlapsCrossAxis = secondary === 0;
        return {
            score: primary + secondary * 2.8 + tieBreaker,
            strict: overlapsCrossAxis || secondary <= primary * 1.45 + 90
        };
    }

    function findNextInDirection(origin, direction) {
        const list = getFocusables();
        if (list.length === 0) {
            return null;
        }
        if (!origin || !isElementVisible(origin)) {
            return list[0];
        }

        const from = origin.getBoundingClientRect();
        let bestStrict = null;
        let bestStrictScore = Infinity;
        let bestFallback = null;
        let bestFallbackScore = Infinity;

        for (let i = 0; i < list.length; i += 1) {
            const candidate = list[i];
            if (candidate === origin) {
                continue;
            }
            const metric = scoreCandidate(from, candidate.getBoundingClientRect(), direction);
            if (!metric) {
                continue;
            }
            if (metric.strict && metric.score < bestStrictScore) {
                bestStrictScore = metric.score;
                bestStrict = candidate;
            }
            if (metric.score < bestFallbackScore) {
                bestFallbackScore = metric.score;
                bestFallback = candidate;
            }
        }

        return bestStrict || bestFallback;
    }

    function restoreFocusToScope() {
        const list = getFocusables();
        if (list.length === 0) {
            return false;
        }
        if (currentFocused && isElementVisible(currentFocused) && isWithinActiveScope(currentFocused)) {
            return setFocus(currentFocused);
        }
        return setFocus(list[0]);
    }

    function moveFocusWithinScope(backwards) {
        const list = getFocusables();
        if (list.length === 0) {
            return false;
        }
        let index = list.indexOf(currentFocused);
        if (index < 0) {
            index = list.indexOf(document.activeElement);
        }
        const nextIndex = backwards
            ? index <= 0
                ? list.length - 1
                : index - 1
            : index < 0 || index >= list.length - 1
                ? 0
                : index + 1;
        return setFocus(list[nextIndex]);
    }

    function syncWithActiveElement() {
        const active = document.activeElement;
        if (getActiveFocusScope()) {
            if (!isWithinActiveScope(active)) {
                restoreFocusToScope();
                return;
            }
        }
        if (active && active.matches && active.matches("[data-focusable='true']")) {
            if (active.tagName === "INPUT") {
                if (editingInput !== active) {
                    enterEditing(active);
                }
                return;
            }
            if (editingInput) {
                exitEditing(false);
            }
            highlightTarget(active);
            return;
        }
        if (editingInput) {
            exitEditing(true);
        }
    }

    function handleKeyDown(event) {
        if (wakeOverlayHandler && wakeOverlayHandler(event)) {
            return;
        }

        if (event.key === "Tab" || getKeyCode(event) === 9) {
            if (getActiveFocusScope()) {
                event.preventDefault();
                moveFocusWithinScope(Boolean(event.shiftKey));
                return;
            }
            window.setTimeout(syncWithActiveElement, 0);
            return;
        }

        const direction = getDirection(event);

        const activeNativeInput =
            document.activeElement &&
            document.activeElement.tagName === "INPUT" &&
            document.activeElement.matches("[data-focusable='true']")
                ? document.activeElement
                : null;

        if (activeNativeInput && editingInput !== activeNativeInput) {
            enterEditing(activeNativeInput);
        } else if (!activeNativeInput && editingInput) {
            exitEditing(true);
        }

        if (editingInput) {
            if (isImeDoneKey(event) || isImeCancelKey(event) || isBackKey(event) || isSelectKey(event)) {
                event.preventDefault();
                exitEditing(true);
                return;
            }
            if (direction === "up" || direction === "down") {
                event.preventDefault();
                const origin = editingInput;
                exitEditing(false);
                const next = findNextInDirection(origin, direction);
                if (next) {
                    setFocus(next);
                }
                return;
            }
            return;
        }

        if (isBackKey(event) || event.key === "Backspace") {
            const handled = typeof backHandler === "function" ? Boolean(backHandler()) : false;
            if (handled) {
                event.preventDefault();
            }
            return;
        }

        if (direction) {
            event.preventDefault();
            const origin = currentFocused && isElementVisible(currentFocused)
                ? currentFocused
                : document.activeElement;
            const next = findNextInDirection(origin, direction);
            if (next) {
                setFocus(next);
            }
            return;
        }

        if (isSelectKey(event)) {
            const target = currentFocused && isElementVisible(currentFocused) && isWithinActiveScope(currentFocused)
                ? currentFocused
                : isWithinActiveScope(document.activeElement)
                    ? document.activeElement
                    : null;
            if (!target || !target.matches("[data-focusable='true']")) {
                event.preventDefault();
                focusDefault();
                return;
            }
            if (target.tagName === "INPUT") {
                event.preventDefault();
                enterEditing(target);
                return;
            }
            event.preventDefault();
            target.click();
            return;
        }

        if (
            currentFocused &&
            currentFocused.tagName === "INPUT" &&
            event.key.length === 1 &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey
        ) {
            enterEditing(currentFocused);
        }
    }

    function handleFocusIn(event) {
        const target = event.target;
        if (getActiveFocusScope() && !isWithinActiveScope(target)) {
            restoreFocusToScope();
            return;
        }
        if (!target || !target.matches || !target.matches("[data-focusable='true']")) {
            return;
        }
        if (target.tagName === "INPUT") {
            if (editingInput !== target) {
                enterEditing(target);
            }
            return;
        }
        if (editingInput) {
            exitEditing(false);
        }
        highlightTarget(target);
    }

    function handleFocusOut(event) {
        if (editingInput && event.target === editingInput) {
            const prev = editingInput;
            editingInput = null;
            prev.classList.remove("is-editing");
            updateInputHint(prev, false);
        }
    }

    function handleClick(event) {
        if (event.detail === 0) {
            return;
        }
        const focusable = event.target && event.target.closest
            ? event.target.closest("[data-focusable='true']")
            : null;
        if (!focusable || !isWithinActiveScope(focusable)) {
            return;
        }
        if (focusable.tagName === "INPUT") {
            enterEditing(focusable);
            return;
        }
        setFocus(focusable);
    }

    function handleKeyUp(event) {
        if (event.key === "Tab" || getKeyCode(event) === 9) {
            syncWithActiveElement();
        }
    }

    function init() {
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        document.addEventListener("focusin", handleFocusIn);
        document.addEventListener("focusout", handleFocusOut);
        document.addEventListener("click", handleClick, true);
    }

    function setHandlers(handlers) {
        backHandler = handlers && handlers.onBack ? handlers.onBack : null;
        wakeOverlayHandler = handlers && handlers.onWakeOverlay ? handlers.onWakeOverlay : null;
    }

    function getCurrentFocusId() {
        return currentFocused ? currentFocused.getAttribute("data-focus-id") : null;
    }

    function getCurrentFocusElement() {
        return currentFocused;
    }

    function isEditing() {
        return Boolean(editingInput);
    }

    app.remoteControl = {
        init,
        setHandlers,
        setFocus,
        focusDefault,
        exitEditing,
        getCurrentFocusId,
        getCurrentFocusElement,
        isEditing,
        isBackKey
    };
})();
