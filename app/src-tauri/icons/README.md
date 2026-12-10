The app's icons: the old desktop app's set (`desktop/src-tauri/icons/`), copied as they are so the
installed app keeps its icon when it updates into this one.

There is no vector source here. To make a new set, render the artwork to a 1024 px PNG and run

    yarn --cwd app tauri icon <that.png> -o <a scratch folder>

then copy over the files that are already here (the command also writes `android/` and `ios/`
folders, which this app does not use). The tray images (`tray-template.png`, `tray-busy/`) are only
read when brand.json `tray` is true.
