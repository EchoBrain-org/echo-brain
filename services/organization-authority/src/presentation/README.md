# Presentation

`organization-authority-http-server.ts` owns bounded HTTP mechanics and route
dispatch for the Organization Authority API. It checks request shapes with the
`organization-api` validators, then calls the application behind the route. The
`*-http-application*.ts` files declare those applications.

Presentation does not open persistence, sign records, select providers, or own
process lifecycle. Provider ingress, `person tools`, meetings and reviews are
mounted through `ProviderHttpApplicationV1`, and each of those applications
checks its own requests. A mounted route that collides with an Authority route
is rejected.
Authentication and authorization remain application responsibilities rather
than hidden UI or transport behavior.
