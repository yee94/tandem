# Vendored bloodcn / shadcn Components

This directory contains a minimal subset of native Blood shadcn components from:

- Upstream repository: https://github.com/dazacode/bloodcn
- Upstream commit: `61e18c43eec5372071c5197008e61724f54c890c`
- License: MIT (see `LICENSE` in this directory; upstream ports shadcn/ui, MIT)

## Why Vendored Instead of `.Git` Dependency

Direct `.Git` dependency against `61e18c43eec5372071c5197008e61724f54c890c` fails to compile under Blood 0.0.26:
1. `switch.blood` references `ui.motion.SNAP`, which was moved to `motion.SNAP` in Blood 0.0.24.
2. `tabs.blood`'s outer `tabs()` helper triggers a stricter borrow-check error in Blood 0.0.26; `tabs_list()` works unmodified.

The app includes eleven component source files from that commit (`theme`, `themes`, `core`, `button`, `badge`, `input`, `checkbox`, `dialog`, `alert`, `separator`, `sidebar`).

Tandem customizes the button, dialog and sheet materials in `button.blood` and `dialog.blood`.
