import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DB } from '../database/database.module';
import type { DbAdapter } from '../database/db.adapter';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

type Row = Record<string, unknown>;
type FeatureInput = {
  nameOriginal?: string;
  valueOriginal?: string;
  normalizedKey?: string | null;
  valueNumber?: number | null;
  valueBoolean?: boolean | null;
  valueUnit?: string | null;
};

const FILTER_TYPES = new Set(['boolean', 'number', 'text', 'select']);
const OPERATORS_BY_TYPE: Record<string, string[]> = {
  boolean: ['eq'],
  number: ['eq', 'gte', 'lte'],
  text: ['eq', 'contains'],
  select: ['eq'],
};
const SORT_COLUMNS: Record<string, string> = {
  price: 'p.price_source',
  title: 'p.title_original',
  reference: 'p.source_reference',
};

@Injectable()
export class ApiService {
  private s3ClientInstance?: S3Client;

  constructor(@Inject(DB) private readonly db: DbAdapter) {}

  async listCategories() {
    return this.db.all(
      `SELECT c.id, c.parent_id AS parentId, c.name_original AS name, c.slug_original AS slug,
              COUNT(pc.property_id) AS propertyCount
       FROM categories c LEFT JOIN property_categories pc ON pc.category_id = c.id
       GROUP BY c.id ORDER BY c.name_original COLLATE NOCASE`,
    );
  }

  async listFilters(includeHidden = false) {
    const rows = await this.db.all<Row>(
      `SELECT \`key\`, label, value_type AS valueType, options_json AS optionsJson,
              operators_json AS operatorsJson, is_filterable AS isFilterable,
              is_public AS isPublic, sort_order AS sortOrder
       FROM property_filter_definitions
       WHERE 1 = 1 ${includeHidden ? '' : 'AND is_filterable = 1 AND is_public = 1'}
       ORDER BY sort_order, label COLLATE NOCASE`,
    );
    return rows.map((row) => ({
      key: row.key,
      label: row.label,
      valueType: row.valueType,
      options: this.parseJson(row.optionsJson as string | null, null),
      operators: this.parseJson(row.operatorsJson as string, []),
      isFilterable: Boolean(row.isFilterable),
      isPublic: Boolean(row.isPublic),
      sortOrder: row.sortOrder,
    }));
  }

  async listProperties(query: Record<string, unknown>, admin = false, includeDisabledFilters = false) {
    const { where, params } = await this.buildWhere(query, admin, includeDisabledFilters);
    const page = query.page === undefined ? 1 : this.positiveInteger(query.page, 1, 'page');
    const pageSize = Math.min(query.pageSize === undefined ? 24 : this.positiveInteger(query.pageSize, 1, 'pageSize'), 100);
    const sortBy = String(query.sortBy ?? 'reference');
    const direction = String(query.direction ?? 'asc').toLowerCase();
    if (!SORT_COLUMNS[sortBy] || !['asc', 'desc'].includes(direction)) {
      throw new BadRequestException('Orden no permitido.');
    }
    const order = `${SORT_COLUMNS[sortBy]} ${direction.toUpperCase()}, p.id ASC`;
    const totalRow = await this.db.get<{ total: number }>(
      `SELECT COUNT(DISTINCT p.id) AS total FROM properties p ${where}`, ...params,
    );
    const total = Number(totalRow?.total ?? 0);
    const rows = await this.db.all<Row>(
      `SELECT p.* FROM properties p ${where}
       ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params, pageSize, (page - 1) * pageSize,
    );
    const data: Row[] = [];
    for (const row of rows) {
      const property = this.serializeProperty(row);
      const cover = await this.db.get<Row>(
        `SELECT id, original_path AS originalPath, storage_key AS storageKey,
                position, is_cover AS isCover
         FROM property_images WHERE property_id = ?
         ORDER BY is_cover DESC, position, id LIMIT 1`,
        row.id,
      );
      data.push({ ...property, coverImage: cover ? this.serializeImage(cover) : null });
    }
    return { data, pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) } };
  }

  async getProperty(id: number, includeInactive = false) {
    const row = await this.db.get<Row>('SELECT * FROM properties WHERE id = ?', id);
    if (!row || (!includeInactive && !row.active_source)) throw new NotFoundException('Inmueble no encontrado.');
    const categories = await this.db.all(
      `SELECT c.id, c.name_original AS name, c.slug_original AS slug
       FROM categories c JOIN property_categories pc ON pc.category_id = c.id
       WHERE pc.property_id = ? ORDER BY c.id`,
      id,
    );
    const featureRows = await this.db.all<Row>(
      `SELECT id, name_original AS originalName, value_original AS originalValue,
              normalized_key AS \`key\`, value_number AS valueNumber,
              value_boolean AS valueBoolean, value_unit AS unit
       FROM property_features WHERE property_id = ? ORDER BY id`,
      id,
    );
    const images = await this.db.all<Row>(
      `SELECT id, original_path AS originalPath, storage_key AS storageKey,
              position, is_cover AS isCover
       FROM property_images WHERE property_id = ? ORDER BY position, id`,
      id,
    );
    return {
      data: {
        ...this.serializeProperty(row),
        categories,
        features: featureRows.map((feature) => ({
          id: feature.id,
          key: feature.key,
          value: feature.valueBoolean === null ? feature.valueNumber ?? feature.originalValue : Boolean(feature.valueBoolean),
          originalName: feature.originalName,
          originalValue: feature.originalValue,
          unit: feature.unit,
        })),
        images: images.map((image) => this.serializeImage(image)),
      },
    };
  }

  private readonly publicSlugIds: Record<string, number> = {
    'alquilar-apartamento-ronda-14240': 393,
    'alquilar-casa-ronda-13761': 4,
    'alquilar-casa-ronda-14268': 405,
    'alquilar-chalet-ronda-14056': 304,
    'alquilar-chalet-ronda-14242': 394,
  };

  async getPropertyBySlug(slug: string) {
    const rows = await this.db.all<{ id: number; active_source: number }>(
      'SELECT id, active_source FROM properties WHERE slug_original = ? ORDER BY id',
      slug,
    );
    if (!rows.length) throw new NotFoundException('Inmueble no encontrado.');
    const mapped = this.publicSlugIds[slug];
    const row = mapped ? rows.find((candidate) => Number(candidate.id) === mapped) : rows.length === 1 ? rows[0] : null;
    if (!row) throw new ConflictException('La URL del inmueble tiene varias correspondencias sin resolución pública.');
    return this.getProperty(Number(row.id), true);
  }

  async getCategoryByPath(pathValue: string) {
    const parts = pathValue.split('/').map((part) => part.trim()).filter(Boolean);
    if (!parts.length) throw new BadRequestException('La ruta de categoría no es válida.');
    let parentId: number | null = null;
    let current: Row | undefined;
    for (const slug of parts) {
      current = await this.db.get<Row>(
        `SELECT id, parent_id AS parentId, name_original AS name, slug_original AS slug
         FROM categories WHERE slug_original = ? ${parentId === null ? 'AND (parent_id = 2 OR parent_id IS NULL OR parent_id = 1)' : 'AND parent_id = ?'}
         ORDER BY id LIMIT 1`,
        ...(parentId === null ? [slug] : [slug, parentId]),
      );
      if (!current) throw new NotFoundException('Categoría no encontrada.');
      parentId = Number(current.id);
    }
    const category = current as Row;
    const children = await this.db.all<Row>(
      `SELECT id, parent_id AS parentId, name_original AS name, slug_original AS slug
       FROM categories WHERE parent_id = ? ORDER BY name_original, id`,
      category.id,
    );
    const ancestors: Row[] = [];
    let walkerParent = category.parentId as number | null;
    while (walkerParent !== null) {
      const parent = await this.db.get<Row>(
        'SELECT id, parent_id AS parentId, name_original AS name, slug_original AS slug FROM categories WHERE id = ?',
        walkerParent,
      );
      if (!parent) break;
      ancestors.unshift(parent);
      walkerParent = (parent.parentId as number | null) ?? null;
    }
    return { data: { ...category, path: parts, ancestors, children } };
  }

  async listHome() {
    const featured = await this.db.all<Row>(
      `SELECT * FROM properties WHERE active_source = 1 AND is_featured = 1 ORDER BY featured_position IS NULL, featured_position, id`,
    );
    const data: Row[] = [];
    for (const row of featured) {
      const property = this.serializeProperty(row);
      const cover = await this.db.get<Row>(
        `SELECT id, original_path AS originalPath, storage_key AS storageKey,
                position, is_cover AS isCover
         FROM property_images WHERE property_id = ?
         ORDER BY is_cover DESC, position, id LIMIT 1`,
        row.id,
      );
      data.push({ ...property, coverImage: cover ? this.serializeImage(cover) : null });
    }
    const content = await this.db.get<Row>("SELECT value FROM site_content WHERE `key` = 'home_featured_text'");
    return { data, featuredText: (content?.value as string) ?? '' };
  }

  async getHomeFeaturedText() {
    const content = await this.db.get<Row>("SELECT value FROM site_content WHERE `key` = 'home_featured_text'");
    return { key: 'home_featured_text', value: (content?.value as string) ?? '' };
  }

  async updateHomeFeaturedText(value: string) {
    const text = String(value ?? '');
    const existing = await this.db.get<Row>("SELECT `key` FROM site_content WHERE `key` = 'home_featured_text'");
    if (existing) {
      await this.db.run("UPDATE site_content SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE `key` = 'home_featured_text'", text);
    } else {
      await this.db.run("INSERT INTO site_content(\`key\`,value,updated_at) VALUES('home_featured_text',?,CURRENT_TIMESTAMP)", text);
    }
    return this.getHomeFeaturedText();
  }

  async listFeaturedAdmin() {
    const rows = await this.db.all<Row>(
      `SELECT id, source_reference AS reference, title_original AS title, is_featured AS isFeatured, featured_position AS featuredPosition
       FROM properties ORDER BY is_featured DESC, featured_position IS NULL, featured_position, id`,
    );
    return rows;
  }

  async setPropertyFeatured(id: number, isFeatured: boolean, featuredPosition: number | null) {
    await this.ensureProperty(this.db, id);
    await this.db.run(
      'UPDATE properties SET is_featured = ?, featured_position = ? WHERE id = ?',
      isFeatured ? 1 : 0,
      featuredPosition,
      id,
    );
    return this.getProperty(id, true);
  }

  async createProperty(input: Row) {
    const property = this.normalizePropertyInput(input, true);
    const id = await this.db.transaction(async (tx) => {
      const result = await tx.run(
        `INSERT INTO properties
         (source_reference, title_original, short_description_original, description_original,
          slug_original, property_type, operation, locality, price_source, active_source,
          built_area_m2, plot_area_m2)
         VALUES (@sourceReference, @title, @shortDescription, @description, @slug,
                 @propertyType, @operation, @locality, @price, @active, @builtAreaM2, @plotAreaM2)`,
        property,
      );
      const newId = Number(result.lastInsertRowid);
      await this.replaceRelations(tx, newId, property.categories as number[], property.features as FeatureInput[]);
      return newId;
    });
    return this.getProperty(id, true);
  }

  async updateProperty(id: number, input: Row) {
    await this.ensureProperty(this.db, id);
    const allowed = new Set([
      'sourceReference', 'title', 'shortDescription', 'description', 'slug',
      'propertyType', 'operation', 'locality', 'price', 'active', 'builtAreaM2', 'plotAreaM2',
    ]);
    const columnMap: Record<string, string> = {
      sourceReference: 'source_reference', title: 'title_original', shortDescription: 'short_description_original',
      description: 'description_original', slug: 'slug_original', propertyType: 'property_type',
      operation: 'operation', locality: 'locality', price: 'price_source', active: 'active_source',
      builtAreaM2: 'built_area_m2', plotAreaM2: 'plot_area_m2',
    };
    const relationFields = new Set(['categories', 'features']);
    const fields = Object.keys(input).filter((key) => allowed.has(key));
    if (Object.keys(input).some((key) => !allowed.has(key) && !relationFields.has(key))) throw new BadRequestException('El inmueble contiene campos no permitidos.');
    const update: Record<string, unknown> = {};
    for (const key of fields) update[columnMap[key]] = key === 'active' ? this.booleanNumber(input[key]) : input[key];
    const updateRelations = 'categories' in input || 'features' in input;
    if (updateRelations) {
      if ('categories' in input && !Array.isArray(input.categories)) throw new BadRequestException('categories debe ser una lista.');
      if ('features' in input && !Array.isArray(input.features)) throw new BadRequestException('features debe ser una lista.');
    }
    await this.db.transaction(async (tx) => {
      if (fields.length) {
        const assignments = Object.keys(update).map((column) => `${column} = @${column}`).join(', ');
        await tx.run(`UPDATE properties SET ${assignments} WHERE id = @id`, { ...update, id });
      }
      if (updateRelations) {
        if ('categories' in input) await this.replaceCategories(tx, id, input.categories as number[]);
        if ('features' in input) await this.replaceFeatures(tx, id, input.features as FeatureInput[]);
      }
    });
    return this.getProperty(id, true);
  }

  async createFilter(input: Row) {
    this.assertKeys(input, ['key', 'label', 'valueType', 'options', 'operators', 'isFilterable', 'isPublic', 'sortOrder'], 'El filtro');
    const filter = this.normalizeFilter(input, true);
    try {
      await this.db.run(
        `INSERT INTO property_filter_definitions
         (\`key\`, label, value_type, options_json, operators_json, is_filterable, is_public, sort_order)
         VALUES (@key, @label, @valueType, @optionsJson, @operatorsJson, @isFilterable, @isPublic, @sortOrder)`,
        filter,
      );
    } catch (error) {
      const code = String((error as { code?: unknown })?.code ?? error);
      if (code.includes('UNIQUE') || code.includes('Duplicate entry') || code === 'ER_DUP_ENTRY') {
        throw new ConflictException('Ya existe esa clave de filtro.');
      }
      throw error;
    }
    return (await this.listFilters(true)).find((candidate) => candidate.key === filter.key);
  }

  async updateFilter(key: string, input: Row) {
    const allowed = new Set(['key', 'label', 'valueType', 'options', 'operators', 'isFilterable', 'isPublic', 'sortOrder']);
    if (Object.keys(input).some((field) => !allowed.has(field))) throw new BadRequestException('El filtro contiene campos no permitidos.');
    const current = await this.db.get<Row>('SELECT * FROM property_filter_definitions WHERE `key`=?', key);
    if (!current) throw new NotFoundException('Filtro no encontrado.');
    if (input.key !== undefined && input.key !== key) throw new BadRequestException('La clave del filtro es estable y no se puede cambiar.');
    const merged = this.normalizeFilter({
      key,
      label: input.label ?? current.label,
      valueType: input.valueType ?? current.value_type,
      options: input.options ?? this.parseJson(current.options_json as string | null, null),
      operators: input.operators ?? this.parseJson(current.operators_json as string, []),
      isFilterable: input.isFilterable ?? Boolean(current.is_filterable),
      isPublic: input.isPublic ?? Boolean(current.is_public),
      sortOrder: input.sortOrder ?? current.sort_order,
    }, true);
    const countRow = await this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM property_features WHERE normalized_key=?', key);
    const valueCount = Number(countRow?.count ?? 0);
    if (valueCount > 0 && merged.valueType !== current.value_type) throw new BadRequestException('No se puede cambiar el tipo de un filtro que ya tiene valores asociados.');
    if (merged.valueType === 'select' && valueCount > 0) {
      const options = this.parseJson(merged.optionsJson, []) as string[];
      const usedRows = await this.db.all<{ value_original: string }>('SELECT DISTINCT value_original FROM property_features WHERE normalized_key=?', key);
      const used = usedRows.map((row) => row.value_original);
      if (used.some((value) => !options.includes(value))) throw new BadRequestException('No se pueden quitar opciones usadas por inmuebles hasta actualizar esos valores.');
    }
    await this.db.run(
      `UPDATE property_filter_definitions SET label=@label, value_type=@valueType,
       options_json=@optionsJson, operators_json=@operatorsJson, is_filterable=@isFilterable,
       is_public=@isPublic, sort_order=@sortOrder WHERE \`key\`=@key`,
      merged,
    );
    return (await this.listFilters(true)).find((candidate) => candidate.key === key);
  }

  async createHomeSection(input: Row) {
    this.assertKeys(input, ['title', 'criteria', 'sortOrder', 'isPublished'], 'La sección');
    const section = await this.normalizeHomeSection(input, true);
    const result = await this.db.run(
      'INSERT INTO home_sections(title, criteria_json, sort_order, is_published) VALUES (?, ?, ?, ?)',
      section.title, JSON.stringify(section.criteria), section.sortOrder, section.isPublished,
    );
    return this.getHomeSection(Number(result.lastInsertRowid));
  }

  async updateHomeSection(id: number, input: Row) {
    this.assertKeys(input, ['title', 'criteria', 'sortOrder', 'isPublished'], 'La sección');
    const current = await this.db.get<Row>('SELECT * FROM home_sections WHERE id=?', id);
    if (!current) throw new NotFoundException('Sección no encontrada.');
    const section = await this.normalizeHomeSection({
      title: input.title ?? current.title,
      criteria: input.criteria ?? this.parseJson(current.criteria_json as string, {}),
      sortOrder: input.sortOrder ?? current.sort_order,
      isPublished: input.isPublished ?? Boolean(current.is_published),
    }, true);
    await this.db.run(
      'UPDATE home_sections SET title=?, criteria_json=?, sort_order=?, is_published=? WHERE id=?',
      section.title, JSON.stringify(section.criteria), section.sortOrder, section.isPublished, id,
    );
    return this.getHomeSection(id);
  }

  async getAgency() {
    const row = await this.db.get<Row>(
      'SELECT id, name, street_address AS streetAddress, postal_code AS postalCode, locality, province, phone, email, opening_hours AS openingHours, updated_at AS updatedAt FROM agency_profile WHERE id = 1',
    );
    if (!row) throw new NotFoundException('Datos de la inmobiliaria no disponibles.');
    return row;
  }

  async updateAgency(input: Row) {
    this.assertKeys(input, ['name', 'streetAddress', 'postalCode', 'locality', 'province', 'phone', 'email', 'openingHours'], 'Los datos de la inmobiliaria');
    const current = await this.db.get<Row>('SELECT * FROM agency_profile WHERE id = 1');
    if (!current) throw new NotFoundException('Datos de la inmobiliaria no disponibles.');
    const agency = this.normalizeAgency({
      name: input.name ?? current.name,
      streetAddress: input.streetAddress ?? current.street_address,
      postalCode: input.postalCode ?? current.postal_code,
      locality: input.locality ?? current.locality,
      province: input.province ?? current.province,
      phone: input.phone ?? current.phone,
      email: input.email ?? current.email,
      openingHours: input.openingHours ?? current.opening_hours,
    });
    await this.db.run(
      'UPDATE agency_profile SET name = ?, street_address = ?, postal_code = ?, locality = ?, province = ?, phone = ?, email = ?, opening_hours = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1',
      agency.name, agency.streetAddress, agency.postalCode, agency.locality,
      agency.province, agency.phone, agency.email, agency.openingHours,
    );
    return this.getAgency();
  }

  private normalizeAgency(input: Row) {
    const limits: Array<[string, string, number]> = [
      ['name', 'name', 120],
      ['streetAddress', 'streetAddress', 160],
      ['postalCode', 'postalCode', 10],
      ['locality', 'locality', 80],
      ['province', 'province', 80],
      ['phone', 'phone', 30],
      ['email', 'email', 160],
      ['openingHours', 'openingHours', 160],
    ];
    const agency: Record<string, string> = {};
    for (const [key, label, maxLength] of limits) {
      const value = String(input[key] ?? '').trim();
      if (!value) throw new BadRequestException(`${label} es obligatorio.`);
      if (value.length > maxLength) throw new BadRequestException(`${label} supera los ${maxLength} caracteres.`);
      agency[key] = value;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(agency.email)) {
      throw new BadRequestException('email debe ser una dirección de correo válida.');
    }
    return agency;
  }

  async listHomeSections() {
    const rows = await this.db.all<Row>('SELECT id, title, criteria_json AS criteriaJson, sort_order AS sortOrder, is_published AS isPublished FROM home_sections ORDER BY sort_order, id');
    return rows.map((row: Row) => ({ ...row, criteria: this.parseJson(row.criteriaJson as string, {}), isPublished: Boolean(row.isPublished) }));
  }

  async addImage(propertyId: number, file: { buffer?: Buffer; originalname: string; mimetype: string }) {
    await this.ensureProperty(this.db, propertyId);
    if (!file.buffer || !this.validImage(file.buffer, file.mimetype)) throw new BadRequestException('Archivo de imagen no válido.');
    const extension = this.imageExtension(file.mimetype);
    const key = `uploads/${randomUUID()}.${extension}`;
    const insertImage = () =>
      this.db.transaction(async (tx) => {
        const max = await tx.get<{ maxPosition: number }>(
          'SELECT COALESCE(MAX(position), 0) AS maxPosition FROM property_images WHERE property_id=?', propertyId,
        );
        const maxPosition = Number(max?.maxPosition ?? 0);
        await tx.run('UPDATE property_images SET is_cover=0 WHERE property_id=?', propertyId);
        const result = await tx.run(
          `INSERT INTO property_images(property_id, original_path, storage_key, position, is_cover)
           VALUES (?, '', ?, ?, ?)`,
          propertyId, key, maxPosition + 1, maxPosition === 0 ? 1 : 0,
        );
        return Number(result.lastInsertRowid);
      });
    if (this.mediaS3Enabled()) {
      await this.putS3Object(key, file.buffer, file.mimetype);
      try {
        const id = await insertImage();
        return (await this.getProperty(propertyId)).data.images.find((image: Row) => image.id === id);
      } catch (error) {
        await this.deleteS3Object(key).catch(() => undefined);
        throw error;
      }
    }
    const root = path.resolve(process.env.MEDIA_ROOT ?? path.resolve(process.cwd(), 'media'));
    await mkdir(root, { recursive: true });
    const destination = this.safeMediaPath(root, key);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(destination), { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(temporary, file.buffer, { flag: 'wx' });
    try {
      await rename(temporary, destination);
      const id = await insertImage();
      return (await this.getProperty(propertyId)).data.images.find((image: Row) => image.id === id);
    } catch (error) {
      await rm(temporary, { force: true });
      await rm(destination, { force: true });
      throw error;
    }
  }

  async updateImage(propertyId: number, imageId: number, input: Row) {
    if (Object.keys(input).some((key) => !['position', 'isCover'].includes(key))) throw new BadRequestException('La imagen contiene campos no permitidos.');
    const image = await this.db.get('SELECT id FROM property_images WHERE id=? AND property_id=?', imageId, propertyId);
    if (!image) throw new NotFoundException('Imagen no encontrada para ese inmueble.');
    const position = input.position === undefined ? undefined : this.positiveInteger(input.position, 1, 'position');
    if (input.isCover !== undefined && typeof input.isCover !== 'boolean') throw new BadRequestException('isCover debe ser booleano.');
    await this.db.transaction(async (tx) => {
      if (input.isCover === true) await tx.run('UPDATE property_images SET is_cover=0 WHERE property_id=?', propertyId);
      const fields: string[] = [];
      const params: unknown[] = [];
      if (position !== undefined) { fields.push('position=?'); params.push(position); }
      if (input.isCover !== undefined) { fields.push('is_cover=?'); params.push(input.isCover ? 1 : 0); }
      if (fields.length) await tx.run(`UPDATE property_images SET ${fields.join(', ')} WHERE id=?`, ...params, imageId);
    });
    return (await this.getProperty(propertyId)).data.images.find((item: Row) => item.id === imageId);
  }

  async deleteImage(propertyId: number, imageId: number) {
    const image = await this.db.get<{ storage_key: string | null }>('SELECT storage_key FROM property_images WHERE id=? AND property_id=?', imageId, propertyId);
    if (!image) throw new NotFoundException('Imagen no encontrada para ese inmueble.');
    await this.db.transaction(async (tx) => {
      await tx.run("DELETE FROM migration_source_map WHERE target_table='property_images' AND target_id=?", imageId);
      await tx.run('DELETE FROM property_images WHERE id=? AND property_id=?', imageId, propertyId);
    });
    if (image.storage_key) {
      if (this.mediaS3Enabled()) {
        await this.deleteS3Object(image.storage_key);
      } else {
        const root = path.resolve(process.env.MEDIA_ROOT ?? path.resolve(process.cwd(), 'media'));
        await rm(this.safeMediaPath(root, image.storage_key), { force: true });
      }
    }
    return { deleted: true, imageId };
  }

  async findImage(imageId: number) {
    const image = await this.db.get<Row>('SELECT * FROM property_images WHERE id=?', imageId);
    if (!image) throw new NotFoundException('Imagen no encontrada.');
    return image;
  }

  mediaS3Enabled() {
    return Boolean(process.env.MEDIA_S3_ENDPOINT);
  }

  async readS3Media(key: string): Promise<{ body: Readable; contentType?: string }> {
    try {
      const result = await this.s3().send(new GetObjectCommand({ Bucket: this.s3Config().bucket, Key: key }));
      if (!result.Body) throw new NotFoundException('Imagen no encontrada.');
      return { body: result.Body as unknown as Readable, contentType: result.ContentType };
    } catch (error) {
      const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (candidate?.name === 'NoSuchKey' || candidate?.$metadata?.httpStatusCode === 404) {
        throw new NotFoundException('Imagen no encontrada.');
      }
      throw error;
    }
  }

  private s3Config() {
    return {
      endpoint: process.env.MEDIA_S3_ENDPOINT,
      bucket: process.env.MEDIA_S3_BUCKET ?? 'ideal-casa-media',
      region: process.env.MEDIA_S3_REGION ?? 'us-east-1',
      accessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY,
      forcePathStyle: process.env.MEDIA_S3_FORCE_PATH_STYLE !== 'false',
    };
  }

  private s3() {
    if (!this.s3ClientInstance) {
      const config = this.s3Config();
      this.s3ClientInstance = new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        forcePathStyle: config.forcePathStyle,
        credentials: config.accessKeyId && config.secretAccessKey
          ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }
          : undefined,
      });
    }
    return this.s3ClientInstance;
  }

  private async putS3Object(key: string, body: Buffer, contentType: string) {
    await this.s3().send(new PutObjectCommand({ Bucket: this.s3Config().bucket, Key: key, Body: body, ContentType: contentType }));
  }

  private async deleteS3Object(key: string) {
    await this.s3().send(new DeleteObjectCommand({ Bucket: this.s3Config().bucket, Key: key }));
  }

  private serializeProperty(row: Row) {
    return {
      id: row.id,
      reference: row.source_reference,
      title: row.title_original,
      slug: row.slug_original,
      propertyType: row.property_type,
      operation: row.operation,
      locality: row.locality,
      price: row.price_source,
      active: Boolean(row.active_source),
      builtAreaM2: row.built_area_m2,
      plotAreaM2: row.plot_area_m2,
      shortDescriptionOriginal: row.short_description_original,
      descriptionOriginal: row.description_original,
      isFeatured: Boolean(row.is_featured),
      featuredPosition: row.featured_position == null ? null : Number(row.featured_position),
    };
  }

  private serializeImage(row: Row) {
    return {
      id: row.id,
      path: row.storageKey || row.originalPath,
      originalPath: row.originalPath,
      storageKey: row.storageKey,
      position: row.position,
      isCover: Boolean(row.isCover),
      url: `/api/v1/media/${row.id}`,
    };
  }

  private async categoryDescendantIds(categoryId: number) {
    const rows = await this.db.all<{ id: number; parent_id: number | null }>(
      'SELECT id, parent_id FROM categories',
    );
    const children = new Map<number, number[]>();
    for (const row of rows) {
      const parent = row.parent_id === null ? null : Number(row.parent_id);
      if (parent === null) continue;
      const list = children.get(parent) ?? [];
      list.push(Number(row.id));
      children.set(parent, list);
    }
    const result: number[] = [];
    const queue = [categoryId];
    const seen = new Set<number>();
    while (queue.length) {
      const current = queue.shift() as number;
      if (seen.has(current)) continue;
      seen.add(current);
      result.push(current);
      for (const child of children.get(current) ?? []) queue.push(child);
    }
    return result;
  }

  private async buildWhere(query: Record<string, unknown>, admin: boolean, includeDisabledFilters = false) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (!admin) clauses.push('p.active_source = 1');
    if (query.q) {
      clauses.push('(p.title_original LIKE ? OR p.source_reference LIKE ? OR p.description_original LIKE ?)');
      const term = `%${String(query.q)}%`;
      params.push(term, term, term);
    }
    if (query.reference) { clauses.push('p.source_reference = ?'); params.push(String(query.reference)); }
    for (const [key, column] of Object.entries({ propertyType: 'p.property_type', operation: 'p.operation', locality: 'p.locality' })) {
      if (query[key] !== undefined) { clauses.push(`${column} = ?`); params.push(String(query[key])); }
    }
    if (query.categoryId !== undefined) {
      const categoryId = this.positiveInteger(query.categoryId, 1, 'categoryId');
      const ids = await this.categoryDescendantIds(categoryId);
      const placeholders = ids.map(() => '?').join(', ');
      clauses.push(`EXISTS (SELECT 1 FROM property_categories pc WHERE pc.property_id = p.id AND pc.category_id IN (${placeholders}))`);
      params.push(...ids);
    }
    for (const [key, column, comparator] of [
      ['minPrice', 'p.price_source', '>='], ['maxPrice', 'p.price_source', '<='],
      ['minBuiltAreaM2', 'p.built_area_m2', '>='], ['maxBuiltAreaM2', 'p.built_area_m2', '<='],
      ['minPlotAreaM2', 'p.plot_area_m2', '>='], ['maxPlotAreaM2', 'p.plot_area_m2', '<='],
    ]) {
      if (query[key] !== undefined) {
        const number = Number(query[key]);
        if (!Number.isFinite(number)) throw new BadRequestException(`${key} debe ser numérico.`);
        clauses.push(`${column} ${comparator} ?`); params.push(number);
      }
    }
    if (query.active !== undefined && admin) {
      clauses.push('p.active_source = ?'); params.push(this.booleanNumber(query.active));
    }
    const definitions = new Map((await this.listFilters(true)).map((item) => [String(item.key), item]));
    for (const [queryKey, raw] of Object.entries(query)) {
      const match = /^filters\[([a-zA-Z0-9_-]+)\](?:\[(eq|gte|lte|contains)\])?$/.exec(queryKey);
      if (!match) continue;
      const key = match[1];
      const definition = definitions.get(key) as Row | undefined;
      if (!definition || (!includeDisabledFilters && !definition.isFilterable) || (!admin && !includeDisabledFilters && !definition.isPublic)) {
        throw new BadRequestException(`Filtro no disponible: ${key}`);
      }
      const value = Array.isArray(raw) ? raw[0] : raw;
      const operator = match[2] ?? 'eq';
      const operators = definition.operators as string[];
      if (!operators.includes(operator)) throw new BadRequestException(`Operador no permitido para ${key}: ${operator}`);
      if (definition.valueType === 'boolean') {
        if (operator !== 'eq') throw new BadRequestException(`El filtro ${key} solo admite igualdad.`);
        const bool = this.booleanNumber(value);
        clauses.push('EXISTS (SELECT 1 FROM property_features f WHERE f.property_id=p.id AND f.normalized_key=? AND f.value_boolean=?)');
        params.push(key, bool);
      } else if (definition.valueType === 'number') {
        const number = Number(value);
        if (!Number.isFinite(number)) throw new BadRequestException(`El filtro ${key} requiere un número.`);
        const comparator = ({ eq: '=', gte: '>=', lte: '<=' } as Record<string, string>)[operator];
        clauses.push(`EXISTS (SELECT 1 FROM property_features f WHERE f.property_id=p.id AND f.normalized_key=? AND f.value_number ${comparator} ?)`);
        params.push(key, number);
      } else {
        const text = operator === 'contains' ? `%${String(value)}%` : String(value);
        clauses.push(`EXISTS (SELECT 1 FROM property_features f WHERE f.property_id=p.id AND f.normalized_key=? AND f.value_original ${operator === 'contains' ? 'LIKE' : '='} ?)`);
        params.push(key, text);
      }
    }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  private normalizePropertyInput(input: Row, creating: boolean) {
    const allowed = new Set(['sourceReference', 'title', 'shortDescription', 'description', 'slug', 'propertyType', 'operation', 'locality', 'price', 'active', 'builtAreaM2', 'plotAreaM2', 'categories', 'features']);
    if (Object.keys(input).some((key) => !allowed.has(key))) throw new BadRequestException('El inmueble contiene campos no permitidos.');
    const title = input.title;
    if (creating && (typeof title !== 'string' || !title.trim())) throw new BadRequestException('title es obligatorio.');
    const categories = input.categories ?? [];
    const features = input.features ?? [];
    if (!Array.isArray(categories) || !Array.isArray(features)) throw new BadRequestException('categories y features deben ser listas.');
    const active = input.active ?? true;
    if (typeof active !== 'boolean') throw new BadRequestException('active debe ser booleano.');
    const price = input.price === undefined ? null : Number(input.price);
    if (price !== null && !Number.isFinite(price)) throw new BadRequestException('price debe ser numérico.');
    const numberOrNull = (value: unknown, key: string) => {
      if (value === undefined || value === null || value === '') return null;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) throw new BadRequestException(`${key} debe ser un número no negativo.`);
      return number;
    };
    return {
      sourceReference: input.sourceReference ?? null,
      title: String(title ?? '').trim(),
      shortDescription: input.shortDescription ?? null,
      description: input.description ?? null,
      slug: input.slug ?? null,
      propertyType: input.propertyType ?? null,
      operation: input.operation ?? null,
      locality: input.locality ?? null,
      price,
      active: active ? 1 : 0,
      builtAreaM2: numberOrNull(input.builtAreaM2, 'builtAreaM2'),
      plotAreaM2: numberOrNull(input.plotAreaM2, 'plotAreaM2'),
      categories: categories.map((id: unknown) => this.positiveInteger(id, 1, 'categoryId')),
      features: features as FeatureInput[],
    };
  }

  private assertKeys(input: Row, allowed: string[], label: string) {
    if (Object.keys(input).some((key) => !allowed.includes(key))) throw new BadRequestException(`${label} contiene campos no permitidos.`);
  }

  private normalizeFilter(input: Row, creating: boolean) {
    const key = String(input.key ?? '');
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(key)) throw new BadRequestException('key debe ser una clave estable en snake_case.');
    const label = String(input.label ?? '').trim();
    if (!label) throw new BadRequestException('label es obligatorio.');
    const valueType = String(input.valueType ?? '');
    if (!FILTER_TYPES.has(valueType)) throw new BadRequestException('valueType debe ser boolean, number, text o select.');
    const options = input.options ?? null;
    if (valueType === 'select' && (!Array.isArray(options) || !options.length || options.some((item) => typeof item !== 'string'))) {
      throw new BadRequestException('Los filtros select requieren una lista de opciones de texto.');
    }
    if (valueType !== 'select' && options !== null) throw new BadRequestException('Solo los filtros select admiten options.');
    const operators = input.operators ?? OPERATORS_BY_TYPE[valueType];
    if (!Array.isArray(operators) || !operators.length || operators.some((item) => !OPERATORS_BY_TYPE[valueType].includes(item))) {
      throw new BadRequestException(`Operadores no permitidos para ${valueType}.`);
    }
    const bool = (value: unknown, fallback: boolean) => value === undefined ? fallback : typeof value === 'boolean' ? value : (() => { throw new BadRequestException('Los indicadores deben ser booleanos.'); })();
    return {
      key,
      label,
      valueType,
      optionsJson: options === null ? null : JSON.stringify(options),
      operatorsJson: JSON.stringify(operators),
      isFilterable: bool(input.isFilterable, true) ? 1 : 0,
      isPublic: bool(input.isPublic, true) ? 1 : 0,
      sortOrder: this.positiveInteger(input.sortOrder ?? 0, 0, 'sortOrder'),
    };
  }

  private async normalizeHomeSection(input: Row, creating: boolean) {
    const title = String(input.title ?? '').trim();
    if (!title) throw new BadRequestException('title es obligatorio.');
    const criteria = input.criteria ?? {};
    if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria)) throw new BadRequestException('criteria debe ser un objeto.');
    await this.validateCriteria(criteria as Row);
    const published = input.isPublished ?? false;
    if (typeof published !== 'boolean') throw new BadRequestException('isPublished debe ser booleano.');
    return { title, criteria, sortOrder: this.positiveInteger(input.sortOrder ?? 0, 0, 'sortOrder'), isPublished: published ? 1 : 0 };
  }

  private async validateCriteria(criteria: Row) {
    const allowed = new Set(['propertyType', 'operation', 'locality', 'minPrice', 'maxPrice', 'minBuiltAreaM2', 'maxBuiltAreaM2', 'minPlotAreaM2', 'maxPlotAreaM2']);
    const definitions = new Map((await this.listFilters(true)).map((item) => [String(item.key), item]));
    for (const [key, value] of Object.entries(criteria)) {
      if (allowed.has(key)) {
        if (['propertyType', 'operation', 'locality'].includes(key) && typeof value !== 'string') {
          throw new BadRequestException(`El criterio ${key} debe ser texto.`);
        }
        if (key.startsWith('min') || key.startsWith('max')) {
          const number = Number(value);
          if (!Number.isFinite(number) || number < 0) throw new BadRequestException(`El criterio ${key} debe ser un número no negativo.`);
        }
        continue;
      }
      const definition = definitions.get(key) as Row | undefined;
      if (!definition) throw new BadRequestException(`Criterio no permitido: ${key}`);
      if (definition.valueType === 'boolean' && typeof value !== 'boolean') throw new BadRequestException(`El criterio ${key} debe ser booleano.`);
      if (definition.valueType === 'number' && !Number.isFinite(Number(value))) throw new BadRequestException(`El criterio ${key} debe ser numérico.`);
      if (definition.valueType === 'select') {
        const options = definition.options as string[];
        if (!options.includes(String(value))) throw new BadRequestException(`El criterio ${key} debe coincidir con una opción configurada.`);
      }
    }
  }

  private homeCriteriaQuery(criteria: Row) {
    const query: Row = { pageSize: 12, sortBy: 'reference', direction: 'asc' };
    const fixed = new Set(['propertyType', 'operation', 'locality', 'minPrice', 'maxPrice', 'minBuiltAreaM2', 'maxBuiltAreaM2', 'minPlotAreaM2', 'maxPlotAreaM2']);
    for (const [key, value] of Object.entries(criteria)) {
      query[fixed.has(key) ? key : `filters[${key}]`] = value;
    }
    return query;
  }

  private async getHomeSection(id: number) {
    const row = await this.db.get<Row>('SELECT id, title, criteria_json AS criteriaJson, sort_order AS sortOrder, is_published AS isPublished FROM home_sections WHERE id=?', id);
    if (!row) throw new NotFoundException('Sección no encontrada.');
    return { ...row, criteria: this.parseJson(row.criteriaJson as string, {}), isPublished: Boolean(row.isPublished) };
  }

  private async replaceRelations(db: DbAdapter, id: number, categories: number[], features: FeatureInput[]) {
    await this.replaceCategories(db, id, categories);
    await this.replaceFeatures(db, id, features);
  }

  private async replaceCategories(db: DbAdapter, id: number, categories: number[]) {
    for (const categoryId of categories) {
      const found = await db.get('SELECT 1 FROM categories WHERE id=?', categoryId);
      if (!found) throw new BadRequestException(`Categoría ${categoryId} no existe.`);
    }
    await db.run('DELETE FROM property_categories WHERE property_id=?', id);
    for (const categoryId of new Set(categories)) {
      await db.run('INSERT INTO property_categories(property_id, category_id) VALUES (?, ?)', id, categoryId);
    }
  }

  private async replaceFeatures(db: DbAdapter, id: number, features: FeatureInput[]) {
    await db.run(
      `DELETE FROM migration_source_map
       WHERE target_table='property_features'
         AND target_id IN (SELECT id FROM property_features WHERE property_id=?)`,
      id,
    );
    await db.run('DELETE FROM property_features WHERE property_id=?', id);
    for (const feature of features) {
      if (typeof feature.nameOriginal !== 'string' || typeof feature.valueOriginal !== 'string') throw new BadRequestException('Cada característica requiere nameOriginal y valueOriginal.');
      const key = feature.normalizedKey ?? null;
      const definition = key
        ? await db.get<{ value_type: string; options_json: string | null }>('SELECT value_type, options_json FROM property_filter_definitions WHERE `key`=?', key)
        : undefined;
      if (key && !definition) throw new BadRequestException(`No existe la definición del filtro ${key}.`);
      let booleanValue: number | null = null;
      if (definition?.value_type === 'boolean') {
        if (typeof feature.valueBoolean !== 'boolean') throw new BadRequestException(`La característica ${key} requiere valueBoolean.`);
        booleanValue = feature.valueBoolean ? 1 : 0;
      }
      if (definition?.value_type === 'number' && (feature.valueNumber === null || feature.valueNumber === undefined || !Number.isFinite(Number(feature.valueNumber)))) {
        throw new BadRequestException(`La característica ${key} requiere valueNumber numérico.`);
      }
      if (definition?.value_type === 'select') {
        const options = this.parseJson(definition.options_json, []) as string[];
        if (!options.includes(feature.valueOriginal)) throw new BadRequestException(`valueOriginal debe coincidir con una opción de ${key}.`);
      }
      await db.run(
        `INSERT INTO property_features(property_id, name_original, value_original, normalized_key, value_number, value_unit, value_boolean)
         VALUES (@propertyId, @nameOriginal, @valueOriginal, @normalizedKey, @valueNumber, @valueUnit, @valueBoolean)`,
        {
          propertyId: id,
          nameOriginal: feature.nameOriginal,
          valueOriginal: feature.valueOriginal,
          normalizedKey: key,
          valueNumber: feature.valueNumber ?? null,
          valueUnit: feature.valueUnit ?? null,
          valueBoolean: booleanValue,
        },
      );
    }
  }

  private async ensureProperty(db: DbAdapter, id: number) {
    const found = await db.get('SELECT 1 FROM properties WHERE id=?', id);
    if (!found) throw new NotFoundException('Inmueble no encontrado.');
  }

  private positiveInteger(value: unknown, minimum: number, key: string) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < minimum) throw new BadRequestException(`${key} debe ser entero mayor o igual a ${minimum}.`);
    return number;
  }

  private booleanNumber(value: unknown) {
    if (value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true') return 1;
    if (value === false || value === 0 || value === '0' || String(value).toLowerCase() === 'false') return 0;
    throw new BadRequestException('Se esperaba un booleano.');
  }

  private parseJson(value: string | null, fallback: unknown) {
    if (!value) return fallback;
    try { return JSON.parse(value); } catch { return fallback; }
  }

  private validImage(buffer: Buffer, mime: string) {
    if (buffer.length > 12 * 1024 * 1024) return false;
    if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (mime === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (mime === 'image/webp') return buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
    return false;
  }

  private imageExtension(mime: string) {
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/png') return 'png';
    if (mime === 'image/webp') return 'webp';
    throw new BadRequestException('Formato de imagen no permitido.');
  }

  private safeMediaPath(root: string, key: string) {
    const resolved = path.resolve(root, key);
    if (!resolved.startsWith(`${root}${path.sep}`)) throw new BadRequestException('Ruta de imagen no válida.');
    return resolved;
  }
}
