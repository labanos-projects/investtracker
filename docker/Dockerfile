# InvestTracker PHP API as a container (Google Cloud Run). The same php/ files as on one.com; the %%…%% placeholders are
# filled from environment variables when the container starts (docker/render-config.php), never at build time.
FROM php:8.3-apache

RUN docker-php-ext-install pdo_mysql \
 && a2enmod rewrite headers remoteip \
 && { echo 'Listen ${PORT}'; } > /etc/apache2/ports.conf \
 && sed -i 's/<VirtualHost \*:80>/<VirtualHost *:${PORT}>/' /etc/apache2/sites-available/000-default.conf \
 && { \
      echo '<Directory /var/www/html>'; \
      echo '  AllowOverride All'; \
      echo '  Options -Indexes'; \
      echo '</Directory>'; \
      echo 'SetEnvIf X-Forwarded-Proto https HTTPS=on'; \
      echo 'RemoteIPHeader X-Forwarded-For'; \
      echo 'ServerTokens Prod'; \
      echo 'ServerSignature Off'; \
    } > /etc/apache2/conf-enabled/investtracker.conf \
 && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
 && { echo 'memory_limit = 256M'; echo 'max_execution_time = 120'; echo 'expose_php = Off'; \
      echo 'post_max_size = 16M'; echo 'upload_max_filesize = 16M'; } > "$PHP_INI_DIR/conf.d/investtracker.ini"

ENV PORT=8080
COPY php/ /var/www/html/
COPY docker/render-config.php docker/entrypoint.sh /opt/investtracker/
RUN chmod +x /opt/investtracker/entrypoint.sh && chown -R www-data:www-data /var/www/html

ENTRYPOINT ["/opt/investtracker/entrypoint.sh"]
CMD ["apache2-foreground"]
