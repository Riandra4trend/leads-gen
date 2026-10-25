import { describe, expect, it } from 'vitest'
import { detectDelimiter, normalizeHeader, parseCsv, readCsvTable } from './index'

describe('parseCsv', () => {
  it('splits simple records on commas and line breaks', () => {
    expect(parseCsv('email,name\njane@acme.ai,Jane\nraj@acme.ai,Raj')).toEqual([
      ['email', 'name'],
      ['jane@acme.ai', 'Jane'],
      ['raj@acme.ai', 'Raj'],
    ])
  })

  it('keeps commas, doubled quotes and line breaks inside quoted fields', () => {
    const text = 'email,company,note\njane@acme.ai,"Acme, Inc.","She said ""hi""\nthen left"\n'
    expect(parseCsv(text)).toEqual([
      ['email', 'company', 'note'],
      ['jane@acme.ai', 'Acme, Inc.', 'She said "hi"\nthen left'],
    ])
  })

  it('handles CRLF, lone CR and a missing final line break', () => {
    expect(parseCsv('a,b\r\n1,2\r3,4')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ])
  })

  it('strips a byte order mark before the first header', () => {
    expect(parseCsv('﻿email,name\r\njane@acme.ai,Jane\r\n')).toEqual([
      ['email', 'name'],
      ['jane@acme.ai', 'Jane'],
    ])
  })

  it('keeps empty fields, including quoted and trailing ones', () => {
    expect(parseCsv('a,b,c\n1,,""\n2,"",\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '', ''],
      ['2', '', ''],
    ])
  })

  it('skips blank lines but keeps rows of empty fields', () => {
    expect(parseCsv('a,b\n\n1,2\n\n\n,\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['', ''],
    ])
  })

  it('treats a quote inside an unquoted field as a literal character', () => {
    expect(parseCsv('a,b\n5" screen,x')).toEqual([
      ['a', 'b'],
      ['5" screen', 'x'],
    ])
  })

  it('closes an unterminated quote at the end of the input', () => {
    expect(parseCsv('a,b\n1,"open\nstill open')).toEqual([
      ['a', 'b'],
      ['1', 'open\nstill open'],
    ])
  })

  it('uses the delimiter it is given', () => {
    expect(parseCsv('a;b\n1,5;2', ';')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ])
  })
})

describe('detectDelimiter', () => {
  it('picks the separator used most in the header row', () => {
    expect(detectDelimiter('email,name,company\nx')).toBe(',')
    expect(detectDelimiter('email;name;company\njane@acme.ai;Jane;Acme, Inc.')).toBe(';')
    expect(detectDelimiter('email\tname\njane@acme.ai\tJane')).toBe('\t')
  })

  it('ignores separators inside quoted header cells and defaults to commas', () => {
    expect(detectDelimiter('"a;b;c",d\n1,2')).toBe(',')
    expect(detectDelimiter('email\njane@acme.ai')).toBe(',')
    expect(detectDelimiter('﻿email;name')).toBe(';')
  })
})

describe('readCsvTable', () => {
  it('returns trimmed headers and the remaining rows', () => {
    expect(readCsvTable(' Email , First Name \njane@acme.ai,Jane')).toEqual({
      headers: ['Email', 'First Name'],
      rows: [['jane@acme.ai', 'Jane']],
    })
    expect(readCsvTable('')).toEqual({ headers: [], rows: [] })
  })
})

describe('normalizeHeader', () => {
  it('turns headers into lower_snake_case variable names', () => {
    expect(normalizeHeader('Email')).toBe('email')
    expect(normalizeHeader(' First Name ')).toBe('first_name')
    expect(normalizeHeader('Company-Name (legal)')).toBe('company_name_legal')
    expect(normalizeHeader('__team size__')).toBe('team_size')
    expect(normalizeHeader('E-mail')).toBe('e_mail')
  })

  it('rejects headers that cannot become a placeholder name', () => {
    expect(normalizeHeader('')).toBeNull()
    expect(normalizeHeader('2024 revenue')).toBeNull()
    expect(normalizeHeader('日本')).toBeNull()
    expect(normalizeHeader('a'.repeat(65))).toBeNull()
    expect(normalizeHeader('a'.repeat(64))).toBe('a'.repeat(64))
  })
})
