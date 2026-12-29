#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>

// Use the token user explicitly. An elevated token's default owner can be Administrators.
typedef union {
    TOKEN_USER user;
    BYTE bytes[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
} UserBuffer;

static PSID current_user(UserBuffer *buffer) {
    HANDLE token;
    DWORD size;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return NULL;
    BOOL ok = GetTokenInformation(token, TokenUser, buffer, sizeof(*buffer), &size);
    CloseHandle(token);
    return ok ? buffer->user.User.Sid : NULL;
}

static int private_object(HANDLE handle, PSID user, BOOL directory) {
    BY_HANDLE_FILE_INFORMATION info;
    if (!GetFileInformationByHandle(handle, &info) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
        !!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != directory) return 0;
    PSID owner = NULL;
    PACL acl = NULL;
    PSECURITY_DESCRIPTOR sd = NULL;
    if (GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                        &owner, NULL, &acl, NULL, &sd) != ERROR_SUCCESS) return 0;
    ACCESS_ALLOWED_ACE *ace = NULL;
    DWORD inherit = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
    int ok = owner && (EqualSid(owner, user) || (!directory && IsWellKnownSid(owner, WinBuiltinAdministratorsSid))) &&
        acl && acl->AceCount == 1 && GetAce(acl, 0, (void **)&ace) &&
        ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE && EqualSid(&ace->SidStart, user) &&
        (!directory || (ace->Header.AceFlags & (inherit | NO_PROPAGATE_INHERIT_ACE | INHERIT_ONLY_ACE)) == inherit);
    LocalFree(sd);
    return ok;
}

int tandem_private_file(HANDLE handle) {
    UserBuffer buffer;
    PSID user = current_user(&buffer);
    return user && private_object(handle, user, FALSE);
}

int tandem_private_dir(const WCHAR *path) {
    UserBuffer buffer;
    PSID user = current_user(&buffer);
    SECURITY_DESCRIPTOR sd;
    struct { ACL acl; ACCESS_ALLOWED_ACE ace; BYTE sid[SECURITY_MAX_SID_SIZE]; } storage;
    if (!user || !InitializeAcl(&storage.acl, sizeof(storage), ACL_REVISION) ||
        !AddAccessAllowedAceEx(&storage.acl, ACL_REVISION, OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE, FILE_ALL_ACCESS, user) ||
        !InitializeSecurityDescriptor(&sd, SECURITY_DESCRIPTOR_REVISION) ||
        !SetSecurityDescriptorOwner(&sd, user, FALSE) ||
        !SetSecurityDescriptorDacl(&sd, TRUE, &storage.acl, FALSE) ||
        !SetSecurityDescriptorControl(&sd, SE_DACL_PROTECTED, SE_DACL_PROTECTED)) return 0;
    SECURITY_ATTRIBUTES sa = { sizeof(sa), &sd, FALSE };
    if (!CreateDirectoryW(path, &sa) && GetLastError() != ERROR_ALREADY_EXISTS) return 0;
    HANDLE dir = CreateFileW(path, READ_CONTROL | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
        NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (dir == INVALID_HANDLE_VALUE) return 0;
    int ok = private_object(dir, user, TRUE);
    CloseHandle(dir);
    return ok;
}
