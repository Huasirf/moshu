/**
 * ProjectCoreRepository — 项目主台账 (project_core 表)
 *
 * 合并 NovelConfig + 架构四大件的统一读写。
 * 始终只有一行数据 (id = 'main')。
 */
import { getProjectDb } from '../database'
import { DEFAULT_AUTHOR_ENDPOINT, readAuthorConfig, type AuthorCoreConfig } from '../../src/shared/author-core'

/** project_core 表行类型 */
export interface ProjectCoreRow {
    id: string
    project_name: string
    genre: string
    sub_genre: string
    target_audience: string
    total_chapters: number
    words_per_chapter: number
    plot_structure: string
    narrative_pov: string
    writing_style: string
    style_reference: string
    reference_works: string
    art_style: string
    negative_prompt: string
    global_guidance: string
    review_guidance: string
    author_core_json?: string
    banned_terms_json: string
    replacements_json: string
    golden_finger: string
    core_outline: string
    world_setting: string
    protagonist_profile: string
    rulebook: string
    premise: string
    worldbuilding: string
    characters_arch: string
    synopsis: string
    character_states: string
    created_at: string
    updated_at: string
}

/** 前端使用的驼峰命名接口 */
export interface ProjectCoreData {
    projectName: string
    genre: string
    subGenre: string
    targetAudience: string
    totalChapters: number
    wordsPerChapter: number
    plotStructure: string
    narrativePov: string
    writingStyle: string
    styleReference: string
    referenceWorks: string
    artStyle: string
    negativePrompt: string
    globalGuidance: string
    reviewGuidance?: string
    authorCore?: AuthorCoreConfig
    bannedTerms?: string[]
    replacements?: Record<string, string>
    goldenFinger: string
    coreOutline: string
    worldSetting: string
    protagonistProfile: string
    rulebook: string
    premise: string
    worldbuilding: string
    charactersArch: string
    synopsis: string
    characterStates: string
}

function parseConfigValue(value: string | undefined): unknown {
    if (!value) return undefined
    try { return JSON.parse(value) } catch { return undefined }
}

function bookAuthor(raw: string | undefined): AuthorCoreConfig | undefined {
    if (!raw) return undefined
    try { return readAuthorConfig(JSON.parse(raw)) } catch {
        // A damaged selection remains editable. Writing requires the author to be selected again.
        return { mode: 'persona', endpoint: DEFAULT_AUTHOR_ENDPOINT }
    }
}

/** 数据库行 → 前端数据 */
function rowToData(row: ProjectCoreRow): ProjectCoreData {
    const terms = parseConfigValue(row.banned_terms_json)
    const replacements = parseConfigValue(row.replacements_json)
    return {
        projectName: row.project_name,
        genre: row.genre,
        subGenre: row.sub_genre,
        targetAudience: row.target_audience,
        totalChapters: row.total_chapters,
        wordsPerChapter: row.words_per_chapter,
        plotStructure: row.plot_structure,
        narrativePov: row.narrative_pov,
        writingStyle: row.writing_style,
        styleReference: row.style_reference ?? '',
        referenceWorks: row.reference_works,
        artStyle: row.art_style ?? '',
        negativePrompt: row.negative_prompt ?? '',
        globalGuidance: row.global_guidance,
        reviewGuidance: row.review_guidance ?? '',
        authorCore: bookAuthor(row.author_core_json),
        bannedTerms: Array.isArray(terms) ? terms.filter((term): term is string => typeof term === 'string') : [],
        replacements: replacements && typeof replacements === 'object' && !Array.isArray(replacements)
            ? Object.fromEntries(Object.entries(replacements).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
            : {},
        goldenFinger: row.golden_finger,
        coreOutline: row.core_outline ?? '',
        worldSetting: row.world_setting ?? '',
        protagonistProfile: row.protagonist_profile ?? '',
        rulebook: row.rulebook ?? '',
        premise: row.premise,
        worldbuilding: row.worldbuilding,
        charactersArch: row.characters_arch,
        synopsis: row.synopsis,
        characterStates: row.character_states,
    }
}

export class ProjectCoreRepository {
    /** 获取项目配置（不存在则返回 null） */
    static get(): ProjectCoreData | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(
            'SELECT * FROM project_core WHERE id = ?'
        ).get('main') as ProjectCoreRow | undefined

        return row ? rowToData(row) : null
    }

    /** 初始化项目配置（创建项目时调用） */
    static init(projectName: string): void {
        const db = getProjectDb()
        if (!db) return

        db.prepare(`
      INSERT OR IGNORE INTO project_core (id, project_name)
      VALUES ('main', ?)
    `).run(projectName)
    }

    /** 更新项目配置（传入部分字段即可） */
    static update(data: Partial<ProjectCoreData>): void {
        const db = getProjectDb()
        if (!db) return

        // 构建动态 SET 子句，只更新传入的字段
        const fieldMap: Record<string, string> = {
            projectName: 'project_name',
            genre: 'genre',
            subGenre: 'sub_genre',
            targetAudience: 'target_audience',
            totalChapters: 'total_chapters',
            wordsPerChapter: 'words_per_chapter',
            plotStructure: 'plot_structure',
            narrativePov: 'narrative_pov',
            writingStyle: 'writing_style',
            styleReference: 'style_reference',
            referenceWorks: 'reference_works',
            artStyle: 'art_style',
            negativePrompt: 'negative_prompt',
            globalGuidance: 'global_guidance',
            reviewGuidance: 'review_guidance',
            goldenFinger: 'golden_finger',
            coreOutline: 'core_outline',
            worldSetting: 'world_setting',
            protagonistProfile: 'protagonist_profile',
            rulebook: 'rulebook',
            premise: 'premise',
            worldbuilding: 'worldbuilding',
            charactersArch: 'characters_arch',
            synopsis: 'synopsis',
            characterStates: 'character_states',
        }

        const setClauses: string[] = []
        const values: unknown[] = []

        for (const [camel, col] of Object.entries(fieldMap)) {
            const value = (data as Record<string, unknown>)[camel]
            if (value !== undefined) {
                setClauses.push(`${col} = ?`)
                values.push(value)
            }
        }

        if (data.bannedTerms !== undefined) {
            setClauses.push('banned_terms_json = ?')
            values.push(JSON.stringify(data.bannedTerms))
        }
        if (data.authorCore !== undefined) {
            setClauses.push('author_core_json = ?')
            values.push(JSON.stringify(readAuthorConfig(data.authorCore)))
        }
        if (data.replacements !== undefined) {
            setClauses.push('replacements_json = ?')
            values.push(JSON.stringify(data.replacements))
        }

        if (setClauses.length === 0) return

        // 追加 updated_at
        setClauses.push("updated_at = datetime('now')")
        values.push('main')

        db.prepare(`
      UPDATE project_core SET ${setClauses.join(', ')} WHERE id = ?
    `).run(...values)
    }
}
