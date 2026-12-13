import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray, IsBoolean, IsEmail, IsInt, IsNumber, IsObject, IsOptional, IsString,
  MaxLength, Min, ValidateNested,
} from 'class-validator';

export class PropertyFeatureDto {
  [key: string]: unknown;
  @ApiProperty({ example: 'Dormitorios' })
  @IsString() nameOriginal!: string;
  @ApiProperty({ example: '3' })
  @IsString() valueOriginal!: string;
  @ApiPropertyOptional({ type: String, example: 'bedrooms', nullable: true })
  @IsOptional() @IsString() normalizedKey?: string | null;
  @ApiPropertyOptional({ type: Number, example: 3, nullable: true })
  @IsOptional() @IsNumber() valueNumber?: number | null;
  @ApiPropertyOptional({ type: Boolean, example: true, nullable: true })
  @IsOptional() @IsBoolean() valueBoolean?: boolean | null;
  @ApiPropertyOptional({ type: String, example: 'm²', nullable: true })
  @IsOptional() @IsString() valueUnit?: string | null;
}

export class CreatePropertyDto {
  [key: string]: unknown;
  @ApiProperty({ example: 'Piso reformado en Ronda' })
  @IsString() title?: string;
  @ApiPropertyOptional({ type: String, example: '13302', nullable: true })
  @IsOptional() @IsString() sourceReference?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional() @IsString() shortDescription?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional() @IsString() description?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional() @IsString() slug?: string | null;
  @ApiPropertyOptional({ type: String, example: 'piso', nullable: true })
  @IsOptional() @IsString() propertyType?: string | null;
  @ApiPropertyOptional({ type: String, example: 'venta', nullable: true })
  @IsOptional() @IsString() operation?: string | null;
  @ApiPropertyOptional({ type: String, example: 'Ronda', nullable: true })
  @IsOptional() @IsString() locality?: string | null;
  @ApiPropertyOptional({ type: Number, example: 185000, nullable: true })
  @IsOptional() @IsNumber() price?: number | null;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional({ type: Number, example: 90, nullable: true })
  @IsOptional() @IsNumber() @Min(0) builtAreaM2?: number | null;
  @ApiPropertyOptional({ type: Number, example: 120, nullable: true })
  @IsOptional() @IsNumber() @Min(0) plotAreaM2?: number | null;
  @ApiPropertyOptional({ type: [Number], example: [] })
  @IsOptional() @IsArray() @IsInt({ each: true }) categories?: number[];
  @ApiPropertyOptional({ type: [PropertyFeatureDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PropertyFeatureDto) features?: PropertyFeatureDto[];
}

export class UpdatePropertyDto extends CreatePropertyDto {
  @IsOptional() @IsString() declare title?: string;
}

export class FilterDefinitionDto {
  [key: string]: unknown;
  @IsString() key?: string;
  @IsString() label?: string;
  @IsString() valueType?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) options?: string[] | null;
  @IsOptional() @IsArray() @IsString({ each: true }) operators?: string[];
  @IsOptional() @IsBoolean() isFilterable?: boolean;
  @IsOptional() @IsBoolean() isPublic?: boolean;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}

export class UpdateFilterDto extends FilterDefinitionDto {
  @IsOptional() @IsString() declare key?: string;
  @IsOptional() @IsString() declare label?: string;
  @IsOptional() @IsString() declare valueType?: string;
}

export class CreateHomeSectionDto {
  [key: string]: unknown;
  @ApiProperty({ example: 'Pisos en Ronda' })
  @IsString() title?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, example: { propertyType: 'piso', locality: 'Ronda', bedrooms: 3 }, description: 'Criterios fijos y filtros dinámicos disponibles en GET /filters.' })
  @IsOptional() @IsObject() criteria?: Record<string, unknown>;
  @ApiPropertyOptional({ example: 1, minimum: 0 })
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional() @IsBoolean() isPublished?: boolean;
}

export class UpdateHomeSectionDto extends CreateHomeSectionDto {
  @IsOptional() @IsString() declare title?: string;
}

export class UpdateImageDto {
  [key: string]: unknown;
  @IsOptional() @IsInt() @Min(1) position?: number;
  @IsOptional() @IsBoolean() isCover?: boolean;
}

export class UpdateAgencyDto {
  [key: string]: unknown;
  @ApiPropertyOptional({ example: 'Ideal Casa', maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional({ example: 'Calle Ejemplo, 1', maxLength: 160 })
  @IsOptional() @IsString() @MaxLength(160) streetAddress?: string;
  @ApiPropertyOptional({ example: '29400', maxLength: 10 })
  @IsOptional() @IsString() @MaxLength(10) postalCode?: string;
  @ApiPropertyOptional({ example: 'Ronda', maxLength: 80 })
  @IsOptional() @IsString() @MaxLength(80) locality?: string;
  @ApiPropertyOptional({ example: 'Málaga', maxLength: 80 })
  @IsOptional() @IsString() @MaxLength(80) province?: string;
  @ApiPropertyOptional({ example: '952 000 000', maxLength: 30 })
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional({ example: 'hola@ideal-casa.es', maxLength: 160 })
  @IsOptional() @IsString() @IsEmail() @MaxLength(160) email?: string;
  @ApiPropertyOptional({ example: 'Lunes a viernes, 10:00–13:30 y 17:00–20:00', maxLength: 160 })
  @IsOptional() @IsString() @MaxLength(160) openingHours?: string;
}
