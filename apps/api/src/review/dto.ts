import { Allow, IsIn, IsNotEmpty, IsString, Length, MaxLength } from "class-validator";

export const ITEM_TYPES = ["item", "rule", "advice", "stage", "threshold", "text"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export class CreateCommentDto {
  @IsString()
  @IsNotEmpty()
  attemptId!: string;

  @IsIn(ITEM_TYPES as unknown as string[])
  itemType!: ItemType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  itemKey!: string;

  @IsString()
  @Length(1, 4000)
  body!: string;

  /**
   * Declared with @Allow so the validation pipe keeps it: the service then rejects any request
   * that sends it, instead of silently trusting a client-chosen version (AT-01 negative).
   */
  @Allow()
  assessmentVersionId?: unknown;
}
