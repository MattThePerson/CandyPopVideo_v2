package routes

import (
    "bytes"
    "encoding/json"
    "html/template"

    "github.com/labstack/echo/v4"

    "cpv_backend/internal/db"
    "cpv_backend/internal/schemas"
)

type embedPageData struct {
    PageTitle string
    DataJSON  template.JS
}

type embedVideoJSON struct {
    Hash         string   `json:"hash"`
    Title        string   `json:"title"`
    FPS          float64  `json:"fps"`
    ExternalURL  string   `json:"externalUrl"`
    Markers      [][3]any `json:"markers"`
    DatedMarkers [][2]any `json:"datedMarkers"`
}

var embedTmpl = template.Must(template.New("embed").Parse(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{.PageTitle}}</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { width: 100%; height: 100%; background: #000; color: #fff; overflow: hidden; }
        #player-host { width: 100%; height: 100%; }
    </style>
</head>
<body>
    <div id="player-host"></div>
    <script type="module">
        import { PassionPlayer } from '/passionplayer.js';

        const { hash, title, fps, externalUrl, markers, datedMarkers } = {{.DataJSON}};

        const player = new PassionPlayer({
            hostEl: document.getElementById('player-host'),
            src: '/media/get/video/' + hash,
            poster: '/media/get/poster/' + hash,
            title,
            resumeKey: hash,
            fps: fps || null,
            thumbnailSize: 0.6,
            externalUrl,
            autoplay: false,
            quiet: false,
        });

        if (markers.length)      player.setMarkers(markers);
        if (datedMarkers.length) player.setDatedMarkers(datedMarkers);

        async function loadViewedSegments() {
            try {
                const res = await fetch('/api/interact/viewings/' + hash);
                if (res.ok) player.setViewedSegments(await res.json());
            } catch { /* non-critical */ }
        }

        async function loadSeekThumbs() {
            player.setSeekThumbsLoading(true);
            try {
                const res = await fetch('/media/ensure/seek-thumbnails/' + hash);
                if (!res.ok) { player.setSeekThumbsLoading(false); return; }
                const [vtt, blob] = await Promise.all([
                    fetch('/media/preview/' + hash + '/seekthumbs.vtt').then(r => r.ok ? r.text() : Promise.reject()),
                    fetch('/media/preview/' + hash + '/seekthumbs.jpg').then(r => r.ok ? r.blob() : Promise.reject()),
                ]);
                player.setSeekThumbs(vtt, URL.createObjectURL(blob));
            } catch { player.setSeekThumbsLoading(false); }
        }

        loadSeekThumbs();
        loadViewedSegments();
    </script>
</body>
</html>`))

func ECHO_get_video_embed(c echo.Context, db_path string) error {
    hash := c.Param("hash")
    vd, err := db.ReadSerializedRowFromTable[schemas.VideoData](db_path, "videos", hash)
    if err != nil {
        return handleServerError(c, 500, "Unable to read from database", err)
    }

    title := vd.Title
    if title == "" {
        title = vd.SceneTitle
    }
    if title == "" {
        title = vd.Filename
    }

    inter, _ := db.ReadSerializedRowFromTable[schemas.VideoInteractions](db_path, "interactions", hash)
    if inter.Markers == nil {
        inter.Markers = [][3]any{}
    }
    if inter.DatedMarkers == nil {
        inter.DatedMarkers = [][2]any{}
    }

    dataBytes, err := json.Marshal(embedVideoJSON{
        Hash:         hash,
        Title:        title,
        FPS:          vd.FPS,
        ExternalURL:  "/video/" + hash,
        Markers:      inter.Markers,
        DatedMarkers: inter.DatedMarkers,
    })
    if err != nil {
        return handleServerError(c, 500, "Failed to encode embed data", err)
    }

    var buf bytes.Buffer
    if err := embedTmpl.Execute(&buf, embedPageData{
        PageTitle: title,
        DataJSON:  template.JS(dataBytes),
    }); err != nil {
        return handleServerError(c, 500, "Failed to render embed page", err)
    }

    return c.HTML(200, buf.String())
}

func IncludeEmbedRoutes(g *echo.Group, db_path string) {
    g.GET("/:hash", func(c echo.Context) error {
        return ECHO_get_video_embed(c, db_path)
    })
}
