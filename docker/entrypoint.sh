#!/bin/sh
set -e
php /opt/investtracker/render-config.php
exec "$@"
