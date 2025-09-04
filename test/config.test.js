import { test, describe } from 'node:test';
import assert from 'node:assert';
import { config, getPlainUrls, getOutputPath } from '../src/config.js';

describe('Configuration Tests', () => {
  test('should load configuration from environment', () => {
    assert.ok(config);
    assert.ok(config.plain);
    assert.ok(config.browserbase);
    assert.ok(config.app);
  });

  test('should generate correct Plain.app URLs', () => {
    const workspaceId = 'test_workspace_123';
    const urls = getPlainUrls(workspaceId);
    
    assert.ok(urls.priorities);
    assert.ok(urls.surveyResponses);
    assert.ok(urls.priorities.includes(workspaceId));
    assert.ok(urls.surveyResponses.includes(workspaceId));
  });

  test('should generate correct output paths', () => {
    const outputPath = getOutputPath();
    assert.ok(outputPath);
    assert.ok(typeof outputPath === 'string');
    
    const subPath = getOutputPath('test');
    assert.ok(subPath.includes('test'));
  });
});
