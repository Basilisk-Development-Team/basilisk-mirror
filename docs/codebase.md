# Getting to know the Basilisk codebase

Basilisk is a fork of Firefox 52 that runs on top of the UXP engine. The code
in `basilisk/` provides the browser you interact with: its windows, tabs,
address bar, bookmarks, settings, and other features.

UXP stands for Unified XUL Platform. It provides the engine and shared services
underneath Basilisk, including page rendering, JavaScript execution, networking,
and the tools used to build the browser's interface. Its source lives in the
`platform/` submodule. When you open a link, Basilisk decides where to open it
and manages the tab; UXP does the work of loading and displaying the page.

That division is useful when finding your way around the repository. For a
change to the browser's menus or tab behavior, start in `basilisk/`. You may
need to follow a call into UXP to understand a shared service, but you can
learn a great deal about the application without exploring the engine first.

## Start with the browser window

A good first file to open is
[`browser.xul`](../basilisk/base/content/browser.xul). It describes the main
browser window: the menus, toolbars, tab strip, and area where pages appear.
XUL is an XML language for describing application interfaces. If you have read
HTML, the markup will look familiar, though its elements describe desktop
controls rather than a web page.

The behavior behind that window lives in
[`browser.js`](../basilisk/base/content/browser.js) and the other scripts in
[`base/content/`](../basilisk/base/content/). JavaScript handles much of what
happens when you click a button, choose a menu item, or switch tabs. CSS controls
the appearance. C++ is used for the executable and parts of the browser's
integration with the operating system, but you will spend much of your time
in JavaScript when working on the interface.

`browser.js` is a large file, and it does not contain everything the window
does. Nearby files such as `browser-sidebar.js`, `browser-places.js`, and
`browser-fullZoom.js` handle individual features. The window loads these
scripts through [`global-scripts.inc`](../basilisk/base/content/global-scripts.inc).
If you are looking for a particular button's behavior, find its element in
`browser.xul`, then follow its event handler into the JavaScript.

You will also encounter the word **chrome**. In this codebase, it means the
browser's own interface and resources. It does not refer to Google Chrome. A URL such as
`chrome://browser/content/browser.xul` points to a file packaged with Basilisk.
The word **content** often means the web page inside a tab, although directories
named `content` also hold interface files, including `browser.xul` itself.

## Finding the rest of the application

Most browser features have a home under
[`basilisk/components/`](../basilisk/components/). Bookmarks and history are in
`places/`, downloads are in `downloads/`, settings are in `preferences/`, and
saving and restoring windows and tabs is handled by `sessionstore/`. The name
“Places” is used throughout the code for bookmarks and history.

These directories contain more than service code. A feature's interface,
JavaScript, and supporting modules may all live together. The files in
`base/content/` connect those features to the main browser window. For example,
`browser-places.js` connects the window's bookmark controls to the code under
`components/places/`.

[`basilisk/modules/`](../basilisk/modules/) holds helpers used by other parts of
the application, such as `SitePermissions.jsm` and `RecentWindow.jsm`. A `.jsm`
file is a JavaScript module that other code can import. Some modules belong
alongside a particular feature, so you will also find them under `components/`.

The visual side of the browser is spread across a few directories:

- [`themes/`](../basilisk/themes/) contains styles and images. Common resources
  live in `shared/`, with Windows, Linux, and macOS styling in `windows/`,
  `linux/`, and `osx/`.
- [`locales/`](../basilisk/locales/) contains translated interface text and
  search engine definitions. The English source strings are under `en-US/`.
  If a label is missing from the XUL or JavaScript you are reading, look for
  its string key here.
- [`branding/`](../basilisk/branding/) supplies product names, icons, and
  branding preferences for the different builds.

[`app/`](../basilisk/app/) contains the executable entry point, application
metadata, and default preferences. [`installer/`](../basilisk/installer/)
contains packaging lists and the Windows installer. The bundled PDF viewer
lives under [`extensions/pdfjs/`](../basilisk/extensions/pdfjs/).

## What happens when Basilisk starts

The executable begins in
[`app/nsBrowserApp.cpp`](../basilisk/app/nsBrowserApp.cpp). This is a relatively
small part of the browser: it loads the runtime entry points and calls
`XRE_main` to start the application.

From there, startup work is shared between services that look after the whole
application and code that sets up each window.
[`nsBrowserGlue.js`](../basilisk/components/nsBrowserGlue.js) handles much of
the application-wide work. It listens for notifications about startup,
restored sessions, and shutdown, and uses them to initialize or clean up
features at the appropriate time.
[`nsBrowserContentHandler.js`](../basilisk/components/nsBrowserContentHandler.js)
handles browser command-line requests and opening windows.

Both are registered in
[`BrowserComponents.manifest`](../basilisk/components/BrowserComponents.manifest).
That registration lets the runtime find and call them. The service system is
called **XPCOM**; names such as `@mozilla.org/browser/browserglue;1` are service
identifiers. You will see application JavaScript use this system to reach
services implemented in JavaScript or C++.

When a browser window loads, `browser.xul` calls `gBrowserInit.onLoad()` in
`browser.js`. This sets up the window's listeners and features, with some work
deferred until later in startup. If a problem happens once when the application
starts, `nsBrowserGlue.js` is worth checking. If it happens every time you open
a window, start with `gBrowserInit` and the scripts it calls.

## Tabs and the address bar

The main window uses a `tabbrowser` control to manage its tabs. Window scripts
refer to it as `gBrowser`, and `gBrowser.selectedBrowser` gives them the browser
element displaying the selected tab's page.

Much of the tab behavior is in
[`tabbrowser.xml`](../basilisk/base/content/tabbrowser.xml). This file uses
**XBL**, an XML language that attaches behavior to interface controls. It
contains JavaScript methods and properties inside XML markup, so a search
limited to `.js` files will miss important code.

The address bar works in a similar way. Its binding lives in
[`urlbarBindings.xml`](../basilisk/base/content/urlbarBindings.xml). When you
enter an address, `handleCommand` processes the input and passes the resulting
URL to navigation helpers. Functions such as `openLinkIn` in
[`utilityOverlay.js`](../basilisk/base/content/utilityOverlay.js) handle opening
it in the current tab, another tab, or a window. The selected browser element
then asks UXP to load the page.

The browser also needs to react to things happening inside a page.
[`content.js`](../basilisk/base/content/content.js) and
[`tab-content.js`](../basilisk/base/content/tab-content.js) are loaded as frame
scripts for that work. They communicate with the window's code through
messages. When following an event from a page to the interface, searching for
the message name can help you find the other end.

## Settings and saved sessions

Many default settings are in
[`app/profile/basilisk.js`](../basilisk/app/profile/basilisk.js). For example,
`browser.startup.page` controls what the browser should show at startup.
Searching for a preference name usually leads you to both its default and
the code that reads it, often through `Services.prefs`.

A **profile** is where Basilisk keeps a user's settings and browser data.
A saved setting can override an application default, which explains why
changing a default may have no visible effect in a profile you already use.
A separate development profile makes it easier to try changes without your
everyday settings getting in the way.

Session restoration has its own code under
[`components/sessionstore/`](../basilisk/components/sessionstore/).
`SessionStore.jsm` is the main place to start; neighboring modules handle
individual jobs such as collecting tab state, scheduling saves, and reading
or writing session files. This is where to look when working on restoring
windows, recovering tabs, or remembering a browsing session across restarts.

## Compatibility scripts for websites

Basilisk includes a small collection of scripts that fill gaps in web APIs or
work around specific compatibility problems. These live in
[`internaluserscripts/`](../basilisk/internaluserscripts/). They are part of the
application even though they run in pages and affect how websites behave.

The loader watches for new documents and injects the bundled scripts when
`browser.internal-userscripts.enabled` is enabled. That preference's default
lives alongside the feature under `internaluserscripts/defaults/preferences/`.

The [internal userscripts README](../basilisk/internaluserscripts/README.md)
explains what each script does. To add one, put it in `bundled-scripts/` and
list it in the feature's `moz.build` so it gets included in the browser.

## How the files get into the browser

Adding a source file does not automatically make it available to the running
application. Each area has build files that describe what to compile or copy,
and where the resulting files belong.

A `moz.build` file lists directories, native sources, JavaScript modules, and
other files to include. A `jar.mn` file maps interface files to their packaged
locations. For example, [`base/jar.mn`](../basilisk/base/jar.mn) packages
`browser.xul` and registers the `browser` content package, making the window
available at `chrome://browser/content/browser.xul`.

The same distinction applies to modules. An import beginning with
`resource:///modules/` refers to an installed application module. To find its
source, look for the filename and its entry in a `moz.build` file.

Some source files contain directives such as `#include` and `#ifdef`. The
build processes these before the files reach the browser: an `#include` pulls
in another file, while an `#ifdef` can include code only for a particular
operating system or enabled feature. Files ending in `.inc` commonly hold
these included fragments. This is why the source you read can differ from
what a particular build actually runs.

[`confvars.sh`](../basilisk/confvars.sh) sets Basilisk's identity, version
handling, branding defaults, and feature choices.
[`app.mozbuild`](../basilisk/app.mozbuild) brings the shared toolkit, branding,
and Basilisk directories into the build. The root [`mach`](../mach) script
calls `platform/mach`, so UXP is needed to build the application even if your
changes are entirely within `basilisk/`. The [README](../README.md) links to
the project's build instructions.

If you see directories named `obj-*` in your checkout, those are build output.
Edit the original source files rather than the copies generated there.

## Following a change through the code

Suppose you want to change a menu item. Find the item in the XUL, follow its
`oncommand` handler, and read the function it calls. Its label may come from
`locales/`, and its appearance may come from `themes/`. A small visible change
can involve several files because the interface, behavior, and text are kept
separately.

For a preference or a named function, a repository search is often the quickest
way in. These examples run from the repository root and stay within Basilisk:

```sh
grep -nir 'gBrowserInit' basilisk/base/content
grep -nir 'browser.startup.page' basilisk
grep -nir 'openLinkIn' basilisk/base/content
grep -nir 'SessionStore' basilisk/components/sessionstore
```

As you follow the code, check how it is loaded as well as what it does. A new
script may need a `moz.build` entry, a `jar.mn` entry, or a reference from an
existing script. Nearby files are useful examples of how that feature is put
together. Once rebuilt, try the behavior in a development profile, including
opening another window or restarting if your change affects startup or saved
state.
