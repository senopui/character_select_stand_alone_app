import * as fs from 'node:fs';
import path from 'node:path';
import { readGenerationMetadata } from './imageMetadata.js';
import { app, ipcMain } from 'electron';
import { collectRelativePaths, getExtraModels } from './modelList.js';

const CAT = '[FileHandlers]';
const appPath = app.isPackaged ? path.join(path.dirname(app.getPath('exe')), 'resources', 'app') : app.getAppPath();

function loadCSVFile(filePath) {
  if (!fs.existsSync(filePath)) {
    console.warn(CAT, `File not found: ${filePath}`);
    return null;
  }

  try {
    console.log(CAT, 'Loading CSV file:', filePath);
    const csvContent = fs.readFileSync(filePath, 'utf-8');
    const lines = csvContent.split('\n').filter(line => line.trim() !== '');
    if (lines.length < 1) {
      throw new Error('CSV file is empty or invalid');
    }

    const csvResult = {};
    for (const [index, line] of lines.entries()) {
      const parts = line.split(',').map(item => item.trim());
      if (parts.length !== 2) {
        console.warn(CAT, `Invalid CSV format at line ${index + 1}: ${line}`);
        continue;
      }
      const [key, value] = parts;
      csvResult[key] = value || '';
    }

    if (Object.keys(csvResult).length === 0) {
      throw new Error('No valid data found in CSV file');
    }

    return csvResult;
  } catch (error) {
    console.error(CAT, 'Error loading CSV file:', error);
    throw new Error(`Failed to load CSV file: ${filePath} - ${error.message}`);
  }
}

function loadJSONFile(filePath) {
  if (!fs.existsSync(filePath)) {
    console.warn(CAT, `File not found: ${filePath}`);
    return null;
  }

  try {
    console.log(CAT, 'Loading JSON file:', filePath);
    const jsonContent = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(jsonContent);
  } catch (error) {
    console.error(CAT, 'Error loading JSON file:', error);
    throw new Error(`Failed to load JSON file: ${error.message}`);
  }
}

function loadAsBase64(filePath) {
  if (!fs.existsSync(filePath)) {
    console.warn(CAT, `File not found: ${filePath}`);
    return null;
  }

  try {
    console.log(CAT, 'Loading file as Base64:', filePath);
    const binaryContent = fs.readFileSync(filePath);
    return binaryContent.toString('base64');
  } catch (error) {
    console.error(CAT, 'Error loading file as Base64:', error);
    throw new Error(`Failed to load file as Base64: ${filePath} - ${error.message}`);
  }
}

function loadFile(relativePath, prefix='', filePath='') {
  try {
    let fullPath = path.join(appPath, relativePath);
    if(filePath !==''){
      fullPath = path.join(path.dirname(relativePath), prefix, filePath);
    }

    const ext = path.extname(fullPath).toLowerCase();

    if (!fs.existsSync(fullPath)) {
      console.error(CAT, `File not found: ${fullPath}`);
      return null;
    }

    if (ext === '.csv') {
      return loadCSVFile(fullPath);
    } else if (ext === '.json') {
      return loadJSONFile(fullPath);
    } else {
      return loadAsBase64(fullPath);
    }
  } catch (error) {
    console.error(CAT, 'Error handling file request:', error);
    return { error: error.message };
  }
}

function setupFileHandlers() {
  ipcMain.handle('read-file', async (event, relativePath, prefix, filePath) => {
    return loadFile(relativePath, prefix, filePath);
  });

  ipcMain.handle('read-safetensors', async (event, modelPath, prefix, filePath) => {
    return readSafetensors(modelPath, prefix, filePath);
  });

  ipcMain.handle('read-image-metadata', async (event, buffer, fileName, fileType) => {
    return readImage(buffer, fileName, fileType);
  });

  ipcMain.handle('read-base64-image-metadata', async (event, dataUrl) => {
    return readBase64Image(dataUrl);
  });
}

function imageFormat(mime) {
  const type = String(mime).split(';', 1)[0].toLowerCase();
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  if (type === 'image/jpeg' || type === 'image/jpg') return 'jpeg';
  return null;
}

function readImage(buffer, fileName, fileType) {
  try {
    const format = imageFormat(fileType);
    if (!format) throw new Error('Only PNG, JPEG and WebP formats are supported');
    return { fileName, fileType, metadata: readGenerationMetadata(Buffer.from(buffer), format) };
  } catch (processingError) {
    console.error(CAT, `Image processing error: ${processingError.message}`);
    return {
      fileName: fileName,
      fileType: fileType,
      error: `Image processing failed: ${processingError.message}`,
      metadata: { note: 'Processing error occurred' }
    };
  }
}

function readFileMetadata(fullPath) {
  try {    
    const buffer = fs.readFileSync(fullPath);
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

    let jsonLength = 0;
    for (let i = 0; i < 8; i++) {
      jsonLength |= view.getUint8(i) << (i * 8);
    }

    if (jsonLength <= 0 || jsonLength > buffer.length - 8) {
      return 'None';
    }

    const jsonBytes = buffer.subarray(8, 8 + jsonLength);
    const jsonString = jsonBytes.toString('utf8');
    const metadata = JSON.parse(jsonString);

    if (metadata.__metadata__) {
      return metadata.__metadata__;
    } else {
      return 'None';
    }
  } catch (error) {
    console.error(CAT, `Reading metadata failed: ${error.message}`);
    return `Error: Reading metadata failed: ${error.message}`;
  }
}

function readSafetensors(modelPath, prefix, filePath) {
  let fullPath = path.join(path.dirname(modelPath), prefix, filePath);
  const extraModels = getExtraModels();

  if (extraModels?.exist && extraModels?.yamlContent) {
    if (fs.existsSync(fullPath) === false) {
      for (const relPath of collectRelativePaths('loras')) {
        const testPath = path.join(extraModels.yamlContent.a111.base_path, relPath, filePath);
        if (fs.existsSync(testPath)) {
          fullPath = testPath;
          console.log(CAT, 'readSafetensors: found LoRA at', fullPath);
          break;
        }
      }
    }
  } else if (fs.existsSync(fullPath) === false) {
    return `Error: File not found: ${fullPath}`;
  }

  return readFileMetadata(fullPath);
}

function readBase64Image(dataUrl) {
  try {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
      console.error(CAT, 'Invalid data URL: Must start with "data:"');
      return null;
    }

    const parts = dataUrl.split(',');
    if (parts.length !== 2) {
      console.error(CAT, 'Invalid data URL: Missing comma separator');
      return null;
    }

    const mimePart = parts[0];
    const dataPart = parts[1];

    if (!mimePart.includes(';base64')) {
      console.error(CAT, 'Invalid data URL: Only base64 encoding is supported');
      return null;
    }

    const mimeType = mimePart.split(':')[1].split(';')[0];
    const format = imageFormat(mimeType);
    if (!format) return {
      error: 'Only PNG, JPEG and WebP formats are supported',
      metadata: { note: 'Unsupported image format' }
    };
    return { metadata: readGenerationMetadata(Buffer.from(dataPart, 'base64'), format) };
  } catch (processingError) {
    console.error(CAT, `Image processing error: ${processingError.message}`);
    return {
      error: `Image processing failed: ${processingError.message}`,
      metadata: { note: 'Processing error occurred' }
    };
  }
}

export {
  loadJSONFile,
  loadCSVFile,
  loadFile,
  setupFileHandlers,
  readImage,
  readSafetensors,
  readBase64Image
};
