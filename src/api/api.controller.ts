import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  Body,
  StreamableFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { ApiService } from './api.service';
import { CreateHomeSectionDto, CreatePropertyDto, FilterDefinitionDto, UpdateAgencyDto, UpdateFilterDto, UpdateHomeSectionDto, UpdateImageDto, UpdatePropertyDto } from './api.dto';

@Controller()
@ApiTags('Ideal Casa')
export class ApiController {
  constructor(private readonly api: ApiService) {}

  @Get('categories')
  @ApiOperation({ summary: 'Listar categorías inmobiliarias' })
  async categories() { return { data: await this.api.listCategories() }; }

  @Get('categories/by-path')
  @ApiOperation({ summary: 'Resolver una categoría por su ruta legacy de slugs' })
  @ApiQuery({ name: 'path', required: true, type: String, description: 'Ruta tipo pisos-ronda/alquilar-piso-ronda' })
  categoryByPath(@Query('path') pathValue: string) { return this.api.getCategoryByPath(String(pathValue ?? '')); }

  @Get('filters')
  @ApiOperation({ summary: 'Listar filtros públicos disponibles' })
  async filters() { return { data: await this.api.listFilters() }; }

  @Get('home')
  @ApiOperation({ summary: 'Obtener secciones publicadas del inicio con sus inmuebles' })
  home() { return this.api.listHome(); }

  @Get('agency')
  @ApiOperation({ summary: 'Obtener los datos públicos de la inmobiliaria' })
  async agency() { return { data: await this.api.getAgency() }; }

  @Get('admin/home-featured-text')
  @ApiOperation({ summary: 'Obtener el texto de portada bajo destacados' })
  async getHomeFeaturedText() { return { data: await this.api.getHomeFeaturedText() }; }

  @Patch('admin/home-featured-text')
  @ApiOperation({ summary: 'Actualizar el texto de portada bajo destacados' })
  async updateHomeFeaturedText(@Body() body: any) {
    return { data: await this.api.updateHomeFeaturedText(String(body?.value ?? '')) };
  }

  @Get('admin/featured-properties')
  @ApiOperation({ summary: 'Listar inmuebles con estado destacado para administración' })
  async featuredAdmin() { return { data: await this.api.listFeaturedAdmin() }; }

  @Patch('admin/properties/:id/featured')
  @ApiOperation({ summary: 'Marcar o desmarcar un inmueble como destacado' })
  async setFeatured(@Param('id', ParseIntPipe) id: number, @Body() body: any) {
    const isFeatured = Boolean(body?.isFeatured);
    const featuredPosition = body?.featuredPosition === null || body?.featuredPosition === undefined || body?.featuredPosition === ''
      ? null : Number(body.featuredPosition);
    return this.api.setPropertyFeatured(id, isFeatured, Number.isFinite(featuredPosition as number) ? (featuredPosition as number) : null);
  }

  @Get('properties/by-slug/:slug')
  @ApiOperation({ summary: 'Buscar inmueble por su slug original' })
  bySlug(@Param('slug') slug: string) { return this.api.getPropertyBySlug(slug); }

  @Get('properties')
  @ApiOperation({ summary: 'Buscar y paginar inmuebles; admite filtros fijos y dinámicos' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Página (por defecto 1).' })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Resultados por página, máximo 100 (por defecto 24).' })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['reference', 'price', 'title'] })
  @ApiQuery({ name: 'direction', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'reference', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Busca en título, referencia y descripción.' })
  @ApiQuery({ name: 'propertyType', required: false, type: String, example: 'piso' })
  @ApiQuery({ name: 'operation', required: false, type: String, example: 'alquiler' })
  @ApiQuery({ name: 'locality', required: false, type: String, example: 'Ronda' })
  @ApiQuery({ name: 'minPrice', required: false, type: Number })
  @ApiQuery({ name: 'maxPrice', required: false, type: Number })
  @ApiQuery({ name: 'minBuiltAreaM2', required: false, type: Number })
  @ApiQuery({ name: 'maxBuiltAreaM2', required: false, type: Number })
  @ApiQuery({ name: 'minPlotAreaM2', required: false, type: Number })
  @ApiQuery({ name: 'maxPlotAreaM2', required: false, type: Number })
  @ApiQuery({ name: 'categoryId', required: false, type: Number, description: 'Filtra por categoría exacta (relación property_categories).' })
  @ApiQuery({ name: 'filters[bedrooms]', required: false, type: Number, description: 'Filtro dinámico de dormitorios.' })
  @ApiQuery({ name: 'filters[bathrooms]', required: false, type: Number, description: 'Filtro dinámico de baños.' })
  @ApiQuery({ name: 'filters[elevator]', required: false, type: Boolean, description: 'Filtro dinámico de ascensor.' })
  @ApiQuery({ name: 'filters[pool]', required: false, type: Boolean, description: 'Filtro dinámico de piscina.' })
  properties(@Query() query: Record<string, unknown>, @Req() req: Request) {
    return this.api.listProperties(query, req.path.startsWith('/api/v1/admin/'));
  }

  @Get('properties/:id')
  @ApiOperation({ summary: 'Consultar el detalle completo de un inmueble activo' })
  @ApiParam({ name: 'id', type: Number, example: 308 })
  property(@Param('id', ParseIntPipe) id: number) { return this.api.getProperty(id); }

  @Get('media/:id')
  async media(@Param('id', ParseIntPipe) id: number, @Res({ passthrough: true }) response: Response) {
    const image = await this.api.findImage(id) as Record<string, unknown>;
    if (this.api.mediaS3Enabled()) {
      const key = image.storage_key || image.original_path;
      if (!key) throw new BadRequestException('La ruta de la imagen no está disponible en este servidor.');
      const object = await this.api.readS3Media(String(key));
      response.type(object.contentType ?? path.extname(String(key)));
      return new StreamableFile(object.body);
    }
    if (image.storage_key) {
      const root = path.resolve(process.env.MEDIA_ROOT ?? path.resolve(process.cwd(), 'media'));
      const file = path.resolve(root, String(image.storage_key));
      if (!file.startsWith(`${root}${path.sep}`)) throw new BadRequestException('Ruta de imagen no válida.');
      await access(file);
      response.type(path.extname(file));
      return new StreamableFile(createReadStream(file));
    }
    const legacyRoot = process.env.LEGACY_MEDIA_ROOT;
    if (!legacyRoot || !image.original_path) throw new BadRequestException('La ruta de la imagen legacy no está disponible en este servidor.');
    const root = path.resolve(legacyRoot);
    const file = path.resolve(root, String(image.original_path));
    if (!file.startsWith(`${root}${path.sep}`)) throw new BadRequestException('Ruta legacy no válida.');
    await access(file);
    response.type(path.extname(file));
    return new StreamableFile(createReadStream(file));
  }

  @Post('admin/properties')
  @ApiOperation({ summary: 'Crear inmueble y sus categorías y características' })
  createProperty(@Body() body: CreatePropertyDto) { return this.api.createProperty(body); }

  @Patch('admin/properties/:id')
  @ApiOperation({ summary: 'Modificar inmueble y sus relaciones' })
  updateProperty(@Param('id', ParseIntPipe) id: number, @Body() body: UpdatePropertyDto) { return this.api.updateProperty(id, body); }

  @Get('admin/properties')
  @ApiOperation({ summary: 'Consultar inmuebles para administración, incluidos inactivos' })
  adminProperties(@Query() query: Record<string, unknown>) { return this.api.listProperties(query, true); }

  @Get('admin/properties/:id')
  @ApiOperation({ summary: 'Consultar detalle administrativo de un inmueble' })
  adminProperty(@Param('id', ParseIntPipe) id: number) { return this.api.getProperty(id, true); }

  @Get('admin/filters')
  @ApiOperation({ summary: 'Listar filtros configurables, incluidos los desactivados' })
  async adminFilters() { return { data: await this.api.listFilters(true) }; }

  @Post('admin/filters')
  @ApiOperation({ summary: 'Crear definición de filtro' })
  createFilter(@Body() body: FilterDefinitionDto) { return this.api.createFilter(body); }

  @Patch('admin/filters/:key')
  @ApiOperation({ summary: 'Modificar definición de filtro' })
  updateFilter(@Param('key') key: string, @Body() body: UpdateFilterDto) { return this.api.updateFilter(key, body); }

  @Get('admin/home-sections')
  @ApiOperation({ summary: 'Listar todas las secciones del inicio, publicadas y en borrador' })
  async homeSections() { return { data: await this.api.listHomeSections() }; }

  @Post('admin/home-sections')
  @ApiOperation({ summary: 'Crear sección del inicio con criterios de filtrado' })
  createHomeSection(@Body() body: CreateHomeSectionDto) { return this.api.createHomeSection(body); }

  @Patch('admin/home-sections/:id')
  @ApiOperation({ summary: 'Modificar título, criterios, orden o publicación de una sección' })
  updateHomeSection(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateHomeSectionDto) { return this.api.updateHomeSection(id, body); }

  @Get('admin/agency')
  @ApiOperation({ summary: 'Consultar los datos de la inmobiliaria para administración' })
  async adminAgency() { return { data: await this.api.getAgency() }; }

  @Patch('admin/agency')
  @ApiOperation({ summary: 'Modificar los datos de la inmobiliaria' })
  async updateAgency(@Body() body: UpdateAgencyDto) { return { data: await this.api.updateAgency(body as Record<string, unknown>) }; }

  @Post('admin/properties/:propertyId/images')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 12 * 1024 * 1024 } }))
  uploadImage(@Param('propertyId', ParseIntPipe) propertyId: number, @UploadedFile() file?: { buffer: Buffer; originalname: string; mimetype: string }) {
    if (!file) throw new BadRequestException('Falta el archivo en el campo file.');
    return this.api.addImage(propertyId, file);
  }
  @Patch('admin/properties/:propertyId/images/:imageId')
  updateImage(@Param('propertyId', ParseIntPipe) propertyId: number, @Param('imageId', ParseIntPipe) imageId: number, @Body() body: UpdateImageDto) {
    return this.api.updateImage(propertyId, imageId, body);
  }
  @Delete('admin/properties/:propertyId/images/:imageId')
  deleteImage(@Param('propertyId', ParseIntPipe) propertyId: number, @Param('imageId', ParseIntPipe) imageId: number) {
    return this.api.deleteImage(propertyId, imageId);
  }
}
