#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <stdio.h>
#include <wayland-client.h>

// Run out of process so a broken or unresponsive EGL driver cannot block startup.
int main(void) {
    struct wl_display *wl = wl_display_connect(NULL);
    if (!wl) return 1;
    EGLDisplay display = eglGetPlatformDisplay(EGL_PLATFORM_WAYLAND_KHR, wl, NULL);
    if (display == EGL_NO_DISPLAY || !eglInitialize(display, NULL, NULL)) return 1;
    PFNEGLQUERYDISPLAYATTRIBEXTPROC query =
        (PFNEGLQUERYDISPLAYATTRIBEXTPROC)eglGetProcAddress("eglQueryDisplayAttribEXT");
    PFNEGLQUERYDEVICESTRINGEXTPROC get =
        (PFNEGLQUERYDEVICESTRINGEXTPROC)eglGetProcAddress("eglQueryDeviceStringEXT");
    EGLAttrib device = 0;
    if (!query || !get || !query(display, EGL_DEVICE_EXT, &device) || !device) return 1;
    const char *node = get((EGLDeviceEXT)device, EGL_DRM_RENDER_NODE_FILE_EXT);
    if (!node || puts(node) < 0) return 1;
    eglTerminate(display);
    wl_display_disconnect(wl);
    return 0;
}
