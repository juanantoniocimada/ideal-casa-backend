# API backend Ideal Casa

El backend local se ejecuta con NestJS y usa la SQLite ya existente del proyecto `ideal-casa-database`. No recrea la base al arrancar.

## Configuración

```sh
DATABASE_PATH=/ruta/ideal-casa.sqlite
MEDIA_ROOT=/ruta/al/volumen/media
LEGACY_MEDIA_ROOT=/ruta/a/ideal-casa-source
PORT=3000
FRONTEND_ORIGIN=http://127.0.0.1:4200
npm run start:dev
```

`DATABASE_PATH` puede omitirse al ejecutar desde este repositorio: usa `../ideal-casa-database/data/ideal-casa.sqlite`. `MEDIA_ROOT` guarda subidas nuevas. `LEGACY_MEDIA_ROOT` es opcional; sin esa carpeta, la API conserva las rutas legacy y devuelve un error claro al intentar servir el medio local. Los endpoints administrativos no tienen autenticación y el proceso escucha en `127.0.0.1`.

## Endpoints

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/v1/categories` | Categorías y número de inmuebles asociados |
| GET | `/api/v1/filters` | Filtros públicos activos |
| GET | `/api/v1/home` | Secciones publicadas y sus inmuebles |
| GET | `/api/v1/properties` | Búsqueda y listado paginado |
| GET | `/api/v1/properties/:id` | Detalle completo por ID nuevo |
| GET | `/api/v1/properties/by-slug/:slug` | Detalle por slug de origen |
| GET | `/api/v1/media/:imageId` | Servir foto nueva o legacy si está montada |
| GET/POST/PATCH | `/api/v1/admin/properties` | Consultar, crear y editar inmuebles y sus relaciones |
| GET | `/api/v1/admin/properties/:id` | Consultar detalle administrativo, incluidos inmuebles inactivos |
| GET/POST/PATCH | `/api/v1/admin/filters` | Administrar el catálogo dinámico de filtros |
| GET/POST/PATCH | `/api/v1/admin/home-sections` | Administrar secciones del inicio |
| POST/PATCH/DELETE | `/api/v1/admin/properties/:id/images` | Subir, ordenar, marcar portada y borrar imágenes |

Listado: `?reference=13302&page=1&pageSize=24&sortBy=price&direction=asc`. Los filtros fijos incluyen `propertyType`, `operation`, `locality`, `minPrice`, `maxPrice`, superficies construida/parcela y `q`. Los filtros dinámicos usan `filters[bedrooms]=3`, `filters[bedrooms][gte]=3` o `filters[elevator]=true`, según el tipo y operadores expuestos por `/filters`.

El detalle de referencia aprobado y vinculado en la migración es `GET /api/v1/properties/308` (ref. `13302`). Las altas y modificaciones administrativas no tienen ruta de borrado de inmuebles. El borrado de una imagen legacy elimina solo su relación en esta SQLite; el archivo de origen se conserva. El borrado de una imagen subida elimina además el archivo bajo `MEDIA_ROOT`.
