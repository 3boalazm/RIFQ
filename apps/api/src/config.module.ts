import { Global, Module } from "@nestjs/common";
import { CONFIG, loadConfig, type AppConfig } from "./config";
import { FIELD_CRYPTO, FieldCrypto } from "./common/field-crypto";

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    {
      // A wrong-length key refuses to start (FieldCrypto's constructor throws).
      provide: FIELD_CRYPTO,
      useFactory: (config: AppConfig) => new FieldCrypto(config.fieldEncryptionKey),
      inject: [CONFIG],
    },
  ],
  exports: [CONFIG, FIELD_CRYPTO],
})
export class ConfigModule {}
