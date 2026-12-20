/* nos-browser: the nOS web browser.
 *
 * GTK3 + WebKitGTK 4.1 shell with a Chromebook-style layout: tab strip,
 * omnibox, back/forward/reload, downloads, find-in-page, zoom, fullscreen.
 * The nOS home button closes the browser and returns to the desktop.
 */
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define APP_ID "os.nos.Browser"
#define HOME_URL "http://127.0.0.1:8080/lemonos/index.html"

typedef struct {
    GtkWindow *win;
    GtkNotebook *tabs;
    GtkEntry *url;
    GtkLabel *status;
    GtkWidget *findbar;
    GtkEntry *findentry;
} App;

static App app;

static void open_uri(App *a, const char *uri);

static const char *home_url(void) {
    const char *u = getenv("NOS_HOME_URL");
    return (u && *u) ? u : HOME_URL;
}

static char *tab_title(WebKitWebView *wv) {
    const char *t = webkit_web_view_get_title(wv);
    if (!t || !*t) {
        const char *uri = webkit_web_view_get_uri(wv);
        t = (uri && *uri) ? uri : "New tab";
    }
    return g_strdup(t);
}

static void sync_ui(WebKitWebView *wv) {
    char *title = tab_title(wv);
    gtk_window_set_title(app.win, title);
    g_free(title);
    if (wv && webkit_web_view_get_uri(wv))
        gtk_entry_set_text(app.url, webkit_web_view_get_uri(wv));
}

static void tab_label(WebKitWebView *wv, GtkWidget *tab) {
    char *title = tab_title(wv);
    GtkWidget *label = gtk_label_new(title);
    gtk_label_set_ellipsize(GTK_LABEL(label), PANGO_ELLIPSIZE_END);
    gtk_label_set_max_width_chars(GTK_LABEL(label), 22);
    gtk_container_add(GTK_CONTAINER(tab), label);
    gtk_widget_show(label);
    g_free(title);
}

static void on_title(WebKitWebView *wv, GParamSpec *ps, gpointer tab) {
    GList *kids = gtk_container_get_children(GTK_CONTAINER(tab));
    if (kids) {
        GtkWidget *label = GTK_WIDGET(kids->data);
        if (GTK_IS_LABEL(label)) {
            char *title = tab_title(wv);
            gtk_label_set_text(GTK_LABEL(label), title);
            g_free(title);
        }
        g_list_free(kids);
    }
    if (gtk_notebook_get_current_page(app.tabs) ==
        (int)gtk_notebook_page_num(app.tabs, GTK_WIDGET(tab)))
        sync_ui(wv);
}

static void on_uri(WebKitWebView *wv, GParamSpec *ps, gpointer data) {
    (void)data;
    if (gtk_notebook_get_current_page(app.tabs) >= 0) sync_ui(wv);
}

static GtkWidget *current_view(void) {
    int i = gtk_notebook_get_current_page(app.tabs);
    if (i < 0) return NULL;
    return gtk_notebook_get_nth_page(app.tabs, i);
}

static void on_load(WebKitWebView *wv, WebKitLoadEvent ev, gpointer data) {
    (void)data;
    if (ev == WEBKIT_LOAD_STARTED) {
        gtk_label_set_text(app.status, "Loading…");
        sync_ui(wv);
    } else if (ev == WEBKIT_LOAD_COMMITTED || ev == WEBKIT_LOAD_FINISHED) {
        gtk_label_set_text(app.status, "");
        sync_ui(wv);
    }
}

static gboolean decide_destination(WebKitDownload *dl, gchar *suggested,
                                  gpointer data) {
    (void)dl;
    (void)data;
    const char *home = g_get_home_dir();
    char *dir = g_build_filename(home, "Downloads", NULL);
    g_mkdir_with_parents(dir, 0700);
    char *base = g_path_get_basename(suggested && *suggested ? suggested : "download");
    char *path = g_build_filename(dir, base, NULL);
    webkit_download_set_destination(dl, path);
    g_free(base);
    g_free(path);
    g_free(dir);
    return TRUE;
}

static void on_download(WebKitWebContext *ctx, WebKitDownload *dl, gpointer d) {
    (void)ctx;
    (void)d;
    g_signal_connect(dl, "decide-destination",
                     G_CALLBACK(decide_destination), NULL);
    gtk_label_set_text(app.status, "Download started…");
}

static gboolean on_key(GtkWidget *w, GdkEventKey *e, gpointer d) {
    (void)w;
    (void)d;
    GtkWidget *view = current_view();
    WebKitWebView *wv = view ? WEBKIT_WEB_VIEW(view) : NULL;
    guint mods = e->state & gtk_accelerator_get_default_mod_mask();
    GtkWidget *focus = gtk_window_get_focus(app.win);
    gboolean typing = focus == GTK_WIDGET(app.url) ||
                      focus == GTK_WIDGET(app.findentry);

    if (typing && !(mods & GDK_CONTROL_MASK) &&
        e->keyval != GDK_KEY_F11)
        return FALSE;   /* normal typing in the omnibox / find box */

    if (e->keyval == GDK_KEY_F11) {
        if (gtk_window_is_maximized(app.win) &&
            !gtk_window_get_decorated(app.win)) {
            gtk_window_set_decorated(app.win, TRUE);
        } else {
            gtk_window_set_decorated(app.win, FALSE);
            gtk_window_maximize(app.win);
        }
        return TRUE;
    }
    if (e->keyval == GDK_KEY_Escape && !typing &&
        !gtk_widget_get_visible(app.findbar)) {
        gtk_window_close(app.win);   /* always a way home */
        return TRUE;
    }
    if ((mods & GDK_CONTROL_MASK) && (mods & GDK_SHIFT_MASK) &&
        (e->keyval == GDK_KEY_f || e->keyval == GDK_KEY_F)) {
        gtk_widget_set_visible(app.findbar, TRUE);
        gtk_widget_grab_focus(GTK_WIDGET(app.findentry));
        return TRUE;
    }
    if (mods == GDK_CONTROL_MASK) {
        switch (e->keyval) {
        case GDK_KEY_t: open_uri(&app, home_url()); return TRUE;
        case GDK_KEY_w:
            if (gtk_notebook_get_n_pages(app.tabs) <= 1)
                gtk_window_close(app.win);
            else
                gtk_notebook_remove_page(app.tabs,
                    gtk_notebook_get_current_page(app.tabs));
            return TRUE;
        case GDK_KEY_l:
            gtk_widget_grab_focus(GTK_WIDGET(app.url));
            return TRUE;
        case GDK_KEY_f:
            gtk_widget_set_visible(app.findbar, TRUE);
            gtk_widget_grab_focus(GTK_WIDGET(app.findentry));
            return TRUE;
        case GDK_KEY_equal:
        case GDK_KEY_plus:
            if (wv) webkit_web_view_set_zoom_level(
                wv, webkit_web_view_get_zoom_level(wv) + 0.1);
            return TRUE;
        case GDK_KEY_minus:
            if (wv) webkit_web_view_set_zoom_level(
                wv, webkit_web_view_get_zoom_level(wv) - 0.1);
            return TRUE;
        case GDK_KEY_0:
            if (wv) webkit_web_view_set_zoom_level(wv, 1.0);
            return TRUE;
        }
    }
    if (mods == GDK_MOD1_MASK) {
        if (e->keyval == GDK_KEY_Left && wv) { webkit_web_view_go_back(wv); return TRUE; }
        if (e->keyval == GDK_KEY_Right && wv) { webkit_web_view_go_forward(wv); return TRUE; }
    }
    return FALSE;
}

static gboolean on_find_key(GtkWidget *w, GdkEventKey *e, gpointer d) {
    (void)w;
    (void)d;
    WebKitWebView *wv = current_view() ? WEBKIT_WEB_VIEW(current_view()) : NULL;
    if (e->keyval == GDK_KEY_Escape) {
        gtk_widget_set_visible(app.findbar, FALSE);
        if (wv) webkit_find_controller_search_finish(
            webkit_web_view_get_find_controller(wv));
        return TRUE;
    }
    if (e->keyval == GDK_KEY_Return && wv) {
        const char *q = gtk_entry_get_text(app.findentry);
        webkit_find_controller_search(webkit_web_view_get_find_controller(wv), q,
            WEBKIT_FIND_OPTIONS_CASE_INSENSITIVE | WEBKIT_FIND_OPTIONS_WRAP_AROUND,
            G_MAXUINT);
        return TRUE;
    }
    return FALSE;
}

/* WebKit "create": target="_blank" and window.open go to a new nOS tab. */
static GtkWidget *create_view(WebKitWebView *wv, WebKitNavigationAction *act,
                              gpointer data) {
    (void)wv;
    (void)data;
    WebKitURIRequest *req = webkit_navigation_action_get_request(act);
    const char *uri = req ? webkit_uri_request_get_uri(req) : NULL;
    if (uri) open_uri(&app, uri);
    return NULL;
}

static void open_uri(App *a, const char *uri) {
    if (!uri || !*uri) uri = home_url();
    WebKitWebView *wv = WEBKIT_WEB_VIEW(webkit_web_view_new());
    webkit_web_view_load_uri(wv, uri);

    GtkWidget *tab = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 0);
    tab_label(wv, tab);

    g_signal_connect(wv, "notify::title", G_CALLBACK(on_title), tab);
    g_signal_connect(wv, "notify::uri", G_CALLBACK(on_uri), NULL);
    g_signal_connect(wv, "load-changed", G_CALLBACK(on_load), NULL);
    g_signal_connect(wv, "create", G_CALLBACK(create_view), NULL);

    gtk_widget_show(GTK_WIDGET(wv));
    int page = gtk_notebook_append_page(a->tabs, GTK_WIDGET(wv), tab);
    gtk_notebook_set_tab_reorderable(a->tabs, GTK_WIDGET(wv), TRUE);
    gtk_notebook_set_current_page(a->tabs, page);
    gtk_widget_grab_focus(GTK_WIDGET(wv));
    sync_ui(wv);
}

static void navigate(GtkWidget *w, gpointer d) {
    (void)w;
    (void)d;
    const char *text = gtk_entry_get_text(app.url);
    char *uri;
    if (!text || !*text) return;
    if (strstr(text, "://")) {
        uri = g_strdup(text);
    } else if (strchr(text, '.') && !strchr(text, ' ')) {
        uri = g_strconcat("https://", text, NULL);
    } else {
        /* not a URL: search */
        char *enc = g_uri_escape_string(text, NULL, TRUE);
        uri = g_strdup_printf("https://duckduckgo.com/?q=%s", enc);
        g_free(enc);
    }
    open_uri(&app, uri);
    g_free(uri);
}

static GtkWidget *icon_button(const char *icon, const char *tip,
                              GCallback cb) {
    GtkWidget *b = gtk_button_new_from_icon_name(icon, GTK_ICON_SIZE_BUTTON);
    gtk_button_set_relief(GTK_BUTTON(b), GTK_RELIEF_NONE);
    gtk_widget_set_tooltip_text(b, tip);
    if (cb) g_signal_connect(b, "clicked", cb, NULL);
    return b;
}

static void on_back(GtkWidget *w, gpointer d) {
    (void)w; (void)d;
    WebKitWebView *wv = current_view() ? WEBKIT_WEB_VIEW(current_view()) : NULL;
    if (wv && webkit_web_view_can_go_back(wv)) webkit_web_view_go_back(wv);
}

static void on_fwd(GtkWidget *w, gpointer d) {
    (void)w; (void)d;
    WebKitWebView *wv = current_view() ? WEBKIT_WEB_VIEW(current_view()) : NULL;
    if (wv && webkit_web_view_can_go_forward(wv)) webkit_web_view_go_forward(wv);
}

static void on_reload(GtkWidget *w, gpointer d) {
    (void)w; (void)d;
    WebKitWebView *wv = current_view() ? WEBKIT_WEB_VIEW(current_view()) : NULL;
    if (wv) webkit_web_view_reload(wv);
}

static void on_home(GtkWidget *w, gpointer d) {
    (void)w; (void)d;
    gtk_window_close(app.win); /* back to the nOS desktop */
}

static void activate(GtkApplication *gtkapp, gpointer user_data) {
    (void)user_data;
    app.win = GTK_WINDOW(gtk_application_window_new(gtkapp));
    gtk_window_set_default_size(app.win, 1280, 800);
    gtk_window_maximize(app.win);
    gtk_window_set_decorated(app.win, FALSE);
    gtk_widget_add_events(GTK_WIDGET(app.win), GDK_KEY_PRESS_MASK);
    g_signal_connect(app.win, "key-press-event", G_CALLBACK(on_key), NULL);

    GtkWidget *root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_container_add(GTK_CONTAINER(app.win), root);

    GtkWidget *bar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4);
    gtk_widget_set_margin_start(bar, 6);
    gtk_widget_set_margin_end(bar, 6);
    gtk_widget_set_margin_top(bar, 6);
    gtk_widget_set_margin_bottom(bar, 6);
    gtk_box_pack_start(GTK_BOX(root), bar, FALSE, FALSE, 0);

    gtk_box_pack_start(GTK_BOX(bar),
        icon_button("go-previous-symbolic", "Back (Alt+Left)", G_CALLBACK(on_back)),
        FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(bar),
        icon_button("go-next-symbolic", "Forward (Alt+Right)", G_CALLBACK(on_fwd)),
        FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(bar),
        icon_button("view-refresh-symbolic", "Reload", G_CALLBACK(on_reload)),
        FALSE, FALSE, 0);

    app.url = GTK_ENTRY(gtk_entry_new());
    gtk_entry_set_placeholder_text(app.url, "Search or enter address");
    gtk_entry_set_icon_from_icon_name(app.url, GTK_ENTRY_ICON_PRIMARY,
                                     "system-search-symbolic");
    gtk_widget_set_hexpand(GTK_WIDGET(app.url), TRUE);
    g_signal_connect(app.url, "activate", G_CALLBACK(navigate), NULL);
    gtk_box_pack_start(GTK_BOX(bar), GTK_WIDGET(app.url), TRUE, TRUE, 0);

    gtk_box_pack_start(GTK_BOX(bar),
        icon_button("go-home-symbolic", "Back to nOS", G_CALLBACK(on_home)),
        FALSE, FALSE, 0);

    app.status = GTK_LABEL(gtk_label_new(""));
    gtk_widget_set_margin_start(GTK_WIDGET(app.status), 8);
    gtk_box_pack_start(GTK_BOX(bar), GTK_WIDGET(app.status), FALSE, FALSE, 0);

    app.tabs = GTK_NOTEBOOK(gtk_notebook_new());
    gtk_notebook_set_scrollable(app.tabs, TRUE);
    gtk_box_pack_start(GTK_BOX(root), GTK_WIDGET(app.tabs), TRUE, TRUE, 0);

    app.findbar = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4);
    gtk_widget_set_margin_start(app.findbar, 6);
    gtk_widget_set_margin_end(app.findbar, 6);
    gtk_widget_set_margin_bottom(app.findbar, 6);
    app.findentry = GTK_ENTRY(gtk_entry_new());
    gtk_entry_set_placeholder_text(app.findentry, "Find in page");
    gtk_widget_set_hexpand(GTK_WIDGET(app.findentry), TRUE);
    g_signal_connect(app.findentry, "key-press-event", G_CALLBACK(on_find_key), NULL);
    gtk_box_pack_start(GTK_BOX(app.findbar), GTK_WIDGET(app.findentry), TRUE, TRUE, 0);
    gtk_widget_set_visible(app.findbar, FALSE);
    gtk_box_pack_start(GTK_BOX(root), app.findbar, FALSE, FALSE, 0);

    g_signal_connect(webkit_web_context_get_default(), "download-started",
                     G_CALLBACK(on_download), NULL);

    const char *initial = (gtkapp && g_getenv("NOS_START_URL"))
        ? g_getenv("NOS_START_URL") : home_url();
    open_uri(&app, initial);

    gtk_widget_show_all(GTK_WIDGET(app.win));
    gtk_window_present(app.win);
    gtk_widget_set_visible(app.findbar, FALSE);
    gtk_notebook_set_show_tabs(app.tabs, TRUE);
}

int main(int argc, char **argv) {
    GtkApplication *gtkapp = gtk_application_new(APP_ID, G_APPLICATION_DEFAULT_FLAGS);
    g_signal_connect(gtkapp, "activate", G_CALLBACK(activate), NULL);
    int status = g_application_run(G_APPLICATION(gtkapp), argc, argv);
    g_object_unref(gtkapp);
    return status;
}
