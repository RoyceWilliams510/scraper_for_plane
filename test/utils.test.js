import { test, describe } from 'node:test';
import assert from 'node:assert';
import { DateUtils, ValidationUtils } from '../src/utils.js';

describe('Date Utils Tests', () => {
  test('should get last N days correctly', () => {
    const result = DateUtils.getLastNDays(7);
    
    assert.ok(result.startDate);
    assert.ok(result.endDate);
    assert.ok(result.formatted);
    assert.ok(result.startDate <= result.endDate);
  });

  test('should parse dates correctly', () => {
    const dateString = '2024-01-15';
    const parsed = DateUtils.parseDate(dateString);
    
    assert.ok(parsed instanceof Date);
    assert.strictEqual(parsed.getFullYear(), 2024);
    assert.strictEqual(parsed.getMonth(), 0); // January is 0
    assert.strictEqual(parsed.getDate(), 15);
  });

  test('should validate date ranges', () => {
    const startDate = new Date('2024-01-01');
    const endDate = new Date('2024-01-31');
    
    assert.ok(DateUtils.isValidRange(startDate, endDate));
    assert.ok(!DateUtils.isValidRange(endDate, startDate)); // Invalid order
  });
});

describe('Validation Utils Tests', () => {
  test('should validate data arrays', () => {
    const validData = [
      { id: 1, name: 'Test 1' },
      { id: 2, name: 'Test 2' },
    ];
    
    const result = ValidationUtils.validateData(validData);
    assert.ok(result.isValid);
    assert.strictEqual(result.recordCount, 2);
  });

  test('should detect invalid data', () => {
    const invalidData = 'not an array';
    
    const result = ValidationUtils.validateData(invalidData);
    assert.ok(!result.isValid);
    assert.ok(result.errors.length > 0);
  });

  test('should validate date ranges', () => {
    const validRange = {
      startDate: new Date('2024-01-01'),
      endDate: new Date('2024-01-31'),
    };
    
    const result = ValidationUtils.validateDateRange(validRange);
    assert.ok(result.isValid);
    assert.strictEqual(result.errors.length, 0);
  });
});
