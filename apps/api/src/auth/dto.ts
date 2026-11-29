import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  MinLength,
} from "class-validator";

export class AcceptInviteDto {
  @IsString()
  @Length(1, 80)
  name!: string;

  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  // 12+ characters per the contract (minLength: 12).
  @IsString()
  @MinLength(12)
  @MaxLength(200)
  password!: string;
}

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  password!: string;
}

export class ConsentDto {
  @IsString()
  @IsNotEmpty()
  consentKey!: string;

  @IsString()
  @IsNotEmpty()
  textVersion!: string;

  @IsIn([true, false])
  accepted!: boolean;
}
