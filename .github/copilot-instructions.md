# Carmelita: contexto de migración

El proyecto está preparando la migración de Ideal Casa a una nueva aplicación.
No presupongas que la migración o la integración entre componentes ya está
completada; comprueba el código y consulta al usuario ante dudas de negocio.

## Carpetas del proyecto

Las siguientes carpetas están al mismo nivel que este repositorio:

- `ideal-casa-backend/`: futuro backend de la migración, desarrollado con NestJS.
- `ideal-casa-frontend/`: futuro frontend de la migración, desarrollado con Angular.
- `ideal-casa-database/`: futura base de datos de la migración; contiene una
  base local SQLite y una interfaz Datasette.
- `ideal-casa-source/`: código original antiguo de Ideal Casa.
- `ideal-casa-database-source/`: base de datos actual antigua, en un volcado SQL.
- `architecture-inception/`: motor y flujo AI-DLC que conduce el trabajo de la IA.

Para una funcionalidad que se esté migrando, consulta las fuentes antiguas
cuando sea relevante y distingue el comportamiento observado de las decisiones
confirmadas para el sistema nuevo. No inventes requisitos ni des por migrada
una funcionalidad sin verificarla.

## Flujo AI-DLC

Cuando se trabaje con un intent, sigue las instrucciones de
`architecture-inception/.github/copilot-instructions.md` y la memoria del
flujo correspondiente. Las transiciones requieren confirmación del usuario.

## Desarrollo local

- Backend: `npm run start:dev`; puerto predeterminado `3000`.
- Frontend: `npm start`; puerto `4300`.
- Base de datos: `./start-ui.sh` desde `ideal-casa-database`; Datasette en
  `http://127.0.0.1:8001`.
- Dashboard AI-DLC: `npm start` desde `architecture-inception/aidlc/dashboard`;
  puerto `4301`.

Ejecuta los comandos desde la carpeta correspondiente. Para validar cambios,
usa las pruebas y compilaciones existentes del componente afectado.
