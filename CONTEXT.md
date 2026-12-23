# AI Usage Dashboard

The language of a local dashboard that shows how much subscription quota and prepaid credit is left.

## Language

**Provider**:
A service whose quota or balance has its own card on the dashboard.
_Avoid_: vendor, tool

**Antigravity**:
The provider whose account quota covers Google's Antigravity products. `agy` names only its command-line tool.
_Avoid_: agy (for the provider), Gemini (for the provider)

**Quota**:
The usage a subscription allows, measured as a percentage of a window. It is never money.
_Avoid_: credit, balance

**Quota group**:
A set of models that share one set of limits inside a provider. Using up one group leaves the others usable.
_Avoid_: bucket, model family

**Quota window**:
A period with its own limit, such as five hours or a week, after which usage returns to zero.
_Avoid_: limit, period

**Not started**:
The state of a quota window that has ended, while its successor has not yet been reported; the card labels it `not started`.
_Avoid_: empty, inactive

**Advisory**:
The dashboard's suggestion for a provider: ok, watch, switch suggested, or unknown.
_Avoid_: alert, warning
