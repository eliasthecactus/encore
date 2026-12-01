"""Admin password from the command line.

    python -m encore.admin reset    forget the admin password, the next visit asks for a new one
    python -m encore.admin status   show whether a password is set

In Docker: docker exec encore python -m encore.admin reset
"""

from __future__ import annotations

import sys

from . import auth


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else ""
    if cmd == "reset":
        auth.reset()
        print("The admin password was removed and everyone was signed out of /admin.")
        if auth.env_password():
            print(f"Note: {auth.ENV_KEY} is set, so that password still applies. Remove it from the "
                  "container's environment and restart Encore to choose a new password on the next visit.")
        else:
            print("The next visit to Encore asks for a new admin password.")
        return 0
    if cmd == "status":
        if auth.env_password():
            print(f"The admin password comes from {auth.ENV_KEY}.")
        elif auth.configured():
            print(f"An admin password is set (stored in {auth.ADMIN_PATH}).")
        else:
            print("No admin password is set. The next visit to Encore asks for one.")
        return 0
    print(__doc__.strip())
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
