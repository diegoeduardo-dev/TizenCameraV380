"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    const SVG_NS = "http://www.w3.org/2000/svg";

    const PATHS = {
        camera: [
            "M4 7h3l2-2h6l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z",
            "M12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
        ],
        plus: [
            "M12 5v14",
            "M5 12h14"
        ],
        search: [
            "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z",
            "M21 21l-4.35-4.35"
        ],
        back: [
            "M19 12H5",
            "M12 19l-7-7 7-7"
        ],
        lock: [
            "M5 11h14a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z",
            "M8 11V7a4 4 0 0 1 8 0v4"
        ],
        eye: [
            "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z",
            "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"
        ],
        eyeOff: [
            "M3 3l18 18",
            "M10.58 10.58a3 3 0 0 0 4.24 4.24",
            "M9.88 5.09A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a17.5 17.5 0 0 1-3.16 4.19",
            "M6.61 6.61A17.6 17.6 0 0 0 2 12s3.5 7 10 7a10.7 10.7 0 0 0 4.39-.91"
        ],
        volumeOn: [
            "M11 5L6 9H2v6h4l5 4V5Z",
            "M15.54 8.46a5 5 0 0 1 0 7.07",
            "M19.07 4.93a10 10 0 0 1 0 14.14"
        ],
        volumeMuted: [
            "M11 5L6 9H2v6h4l5 4V5Z",
            "M22 9l-6 6",
            "M16 9l6 6"
        ],
        refresh: [
            "M21 12a9 9 0 1 1-2.64-6.36",
            "M21 3v6h-6"
        ],
        alert: [
            "M12 9v4",
            "M12 17h.01",
            "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"
        ],
        check: [
            "M20 6L9 17l-5-5"
        ],
        trash: [
            "M3 6h18",
            "M8 6V4h8v2",
            "M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14"
        ],
        play: [
            "M6 4l14 8-14 8V4Z"
        ],
        overlay: [
            "M3 5h18v14H3V5Z",
            "M3 15h18"
        ],
        flask: [
            "M9 3h6",
            "M10 3v5.5L5.2 17a2 2 0 0 0 1.7 3h10.2a2 2 0 0 0 1.7-3L14 8.5V3"
        ],
        wifi: [
            "M5 12.55a11 11 0 0 1 14.08 0",
            "M8.53 16.11a6 6 0 0 1 6.95 0",
            "M12 20h.01"
        ],
        globe: [
            "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z",
            "M2 12h20",
            "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z"
        ]
    };

    function createIcon(name, extraClass) {
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        svg.setAttribute("class", extraClass ? "icon " + extraClass : "icon");

        const segments = PATHS[name] || PATHS.camera;
        for (let i = 0; i < segments.length; i += 1) {
            const path = document.createElementNS(SVG_NS, "path");
            path.setAttribute("d", segments[i]);
            svg.appendChild(path);
        }
        return svg;
    }

    app.icons = {
        create: createIcon
    };
})();
