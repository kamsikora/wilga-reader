import { licenseFiles, readLicense } from './license-files.mjs';

try {
  for (const file of licenseFiles) {
    if (!readLicense(file).equals(readLicense(file, true))) {
      throw new Error(`Kopia ${file} w dist różni się od pliku źródłowego.`);
    }
  }
  console.log('Dokumenty licencyjne w dist są zgodne ze źródłami.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
